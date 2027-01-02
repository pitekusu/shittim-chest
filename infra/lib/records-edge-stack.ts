import {
  CfnOutput,
  CfnParameter,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
  Validations,
  aws_certificatemanager as acm,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_route53 as route53,
  aws_route53_targets as targets,
  aws_s3 as s3,
} from "aws-cdk-lib";
import { Construct } from "constructs";

const SPA_REWRITE_CODE = `function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === "/api" || uri.indexOf("/api/") === 0 ||
      uri.indexOf("/assets/") === 0 || /\\.[^/]+$/.test(uri)) {
    return request;
  }
  if (uri === "/terms" || uri === "/terms/" ||
      uri === "/privacy-policy" || uri === "/privacy-policy/" ||
      uri === "/data-deletion" || uri === "/data-deletion/" ||
      uri === "/design-system" || uri === "/design-system/") {
    request.uri = (uri.charAt(uri.length - 1) === "/" ? uri.slice(0, -1) : uri) + "/index.html";
    return request;
  }
  request.uri = "/index.html";
  return request;
}`;

export class RecordsEdgeStack extends Stack {
  public readonly distribution: cloudfront.Distribution;
  public readonly webBucket: s3.Bucket;

  public constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const publicHostname = new CfnParameter(this, "RecordsPublicHostname", {
      type: "String",
      allowedPattern:
        "^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$",
    });
    const hostedZoneId = new CfnParameter(this, "RecordsHostedZoneId", {
      type: "String",
      allowedPattern: "^Z[A-Z0-9]+$",
    });
    const apiOriginDomain = new CfnParameter(this, "RecordsApiOriginDomain", {
      type: "String",
      allowedPattern: "^[a-z0-9]+\\.execute-api\\.ap-northeast-1\\.amazonaws\\.com$",
    });
    const mediaOriginDomain = new CfnParameter(this, "RecordsMediaOriginDomain", {
      type: "String",
      allowedPattern:
        "^shittim-chest-production-records-media-[0-9]{12}\\.s3\\.ap-northeast-1\\.amazonaws\\.com$",
    });
    const memorialUploadOriginDomain = new CfnParameter(
      this,
      "RecordsMemorialUploadOriginDomain",
      {
        type: "String",
        allowedPattern:
          "^shittim-chest-production-records-memorial-upload-[0-9]{12}\\.s3\\.ap-northeast-1\\.amazonaws\\.com$",
        description: "Exact regional S3 origin used by Memorial presigned POST uploads",
      },
    );

    const hostedZone = route53.HostedZone.fromHostedZoneId(
      this,
      "HostedZone",
      hostedZoneId.valueAsString,
    );
    const certificate = new acm.Certificate(this, "Certificate", {
      domainName: publicHostname.valueAsString,
      keyAlgorithm: acm.KeyAlgorithm.EC_PRIME256V1,
      validation: acm.CertificateValidation.fromDns(hostedZone),
    });

    const accessLogs = new s3.Bucket(this, "WebAccessLogs", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    Validations.of(accessLogs).acknowledge({
      id: "AwsSolutions-S1",
      reason: "The access-log destination cannot recursively log to itself.",
    });
    this.webBucket = new s3.Bucket(this, "WebBucket", {
      bucketName: `shittim-chest-production-records-web-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      serverAccessLogsBucket: accessLogs,
      serverAccessLogsPrefix: "web/",
      versioned: true,
    });

    const responseHeaders = new cloudfront.ResponseHeadersPolicy(
      this,
      "SecurityHeaders",
      {
        responseHeadersPolicyName: "shittim-chest-production-records-security",
        securityHeadersBehavior: {
          contentSecurityPolicy: {
            contentSecurityPolicy: [
              "default-src 'self'",
              "base-uri 'self'",
              `connect-src 'self' https://${memorialUploadOriginDomain.valueAsString}`,
              "font-src 'self'",
              `img-src 'self' data: https://${mediaOriginDomain.valueAsString}`,
              "object-src 'none'",
              "frame-ancestors 'none'",
              "script-src 'self'",
              "style-src 'self'",
            ].join("; "),
            override: true,
          },
          contentTypeOptions: { override: true },
          frameOptions: {
            frameOption: cloudfront.HeadersFrameOption.DENY,
            override: true,
          },
          referrerPolicy: {
            referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER,
            override: true,
          },
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(365),
            includeSubdomains: false,
            override: true,
            preload: false,
          },
          xssProtection: { protection: true, modeBlock: true, override: true },
        },
        customHeadersBehavior: {
          customHeaders: [
            {
              header: "Permissions-Policy",
              value: "camera=(), geolocation=(), microphone=()",
              override: true,
            },
          ],
        },
      },
    );
    const spaRewrite = new cloudfront.Function(this, "SpaRewrite", {
      functionName: "shittim-chest-production-records-spa-rewrite",
      code: cloudfront.FunctionCode.fromInline(SPA_REWRITE_CODE),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const webOrigin = origins.S3BucketOrigin.withOriginAccessControl(this.webBucket);
    const activityHeaders = new cloudfront.ResponseHeadersPolicy(this, "ActivityHeaders", {
      responseHeadersPolicyName: "shittim-chest-production-activity",
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: [
            "default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
            "connect-src 'self'", "media-src 'self' blob:", "font-src 'self'",
            "img-src 'self' data:", "script-src 'self'", "style-src 'self'",
            "frame-ancestors https://discord.com https://ptb.discord.com https://canary.discord.com https://discordapp.com https://ptb.discordapp.com https://canary.discordapp.com",
          ].join("; "),
          override: true,
        },
        contentTypeOptions: { override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true,
        },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: true },
      },
      customHeadersBehavior: { customHeaders: [
        { header: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=()", override: true },
        { header: "X-Robots-Tag", value: "noindex, nofollow", override: true },
      ] },
    });
    // Discord maps / to the /activity directory. Only this HTML can be framed.
    const activityRewrite = new cloudfront.Function(this, "ActivityRewrite", {
      functionName: "shittim-chest-production-activity-rewrite",
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  if (request.uri === "/activity" || request.uri === "/activity/" ||
      request.uri === "/activity/index.html") {
    request.uri = "/activity/index.html";
  } else if (/^\\/activity\\/assets\\/[a-zA-Z0-9_.-]+\\.(js|css|woff2|webp|svg|mp4|vtt)$/.test(request.uri)) {
    request.uri = request.uri.slice("/activity".length);
  } else {
    return { statusCode: 404 };
  }
  return request;
}`),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const activityPage: cloudfront.BehaviorOptions = {
      origin: webOrigin, compress: true,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      functionAssociations: [
        { eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: activityRewrite },
      ],
      responseHeadersPolicy: activityHeaders,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
    };
    this.distribution = new cloudfront.Distribution(this, "Distribution", {
      certificate,
      comment: "Authenticated Shittim Chest Records web application",
      defaultBehavior: {
        origin: webOrigin,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        compress: true,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: spaRewrite,
          },
        ],
        responseHeadersPolicy: responseHeaders,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      additionalBehaviors: {
        "/activity/api/*": {
          origin: new origins.HttpOrigin(apiOriginDomain.valueAsString, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: new cloudfront.OriginRequestPolicy(this, "ActivityApiOrigin", {
            headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList("Content-Type"),
            cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
            queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.none(),
          }),
          responseHeadersPolicy: responseHeaders,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
        },
        "/activity/assets/*": {
          ...activityPage,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: responseHeaders,
        },
        "/activity": activityPage,
        "/activity/*": activityPage,
        ...Object.fromEntries(["/records/*", "/og/*"].map((path) => [path, {
          origin: new origins.HttpOrigin(apiOriginDomain.valueAsString, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: new cloudfront.CachePolicy(this, path === "/og/*" ? "PreviewImageCache" : "PreviewHtmlCache", {
            minTtl: Duration.seconds(0), defaultTtl: Duration.seconds(0),
            maxTtl: Duration.days(365),
            cookieBehavior: cloudfront.CacheCookieBehavior.none(),
            queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
            headerBehavior: cloudfront.CacheHeaderBehavior.none(),
          }),
          compress: true,
          responseHeadersPolicy: responseHeaders,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        }])),
        "/api/*": {
          origin: new origins.HttpOrigin(apiOriginDomain.valueAsString, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          compress: true,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: responseHeaders,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        },
        "/assets/*": {
          origin: webOrigin,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          compress: true,
          responseHeadersPolicy: responseHeaders,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        },
      },
      defaultRootObject: "index.html",
      domainNames: [publicHostname.valueAsString],
      enableIpv6: true,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_3_2025,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR1",
      reason: "The authenticated friend-scale application is intentionally available globally.",
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR2",
      reason:
        "Guild authentication, API throttling, and private origins provide the approved v1 boundary without recurring WAF cost.",
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR3",
      reason:
        "Standard CloudFront logs are disabled so authenticated record identifiers are not persisted in URI logs; aggregate metrics and content-free API logs remain available.",
    });

    new route53.ARecord(this, "Ipv4Alias", {
      zone: hostedZone,
      recordName: `${publicHostname.valueAsString}.`,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution)),
    });
    new route53.AaaaRecord(this, "Ipv6Alias", {
      zone: hostedZone,
      recordName: `${publicHostname.valueAsString}.`,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution)),
    });

    new CfnOutput(this, "RecordsPublicOrigin", {
      value: `https://${publicHostname.valueAsString}`,
    });
    new CfnOutput(this, "RecordsWebBucketName", { value: this.webBucket.bucketName });
    new CfnOutput(this, "RecordsDistributionId", {
      value: this.distribution.distributionId,
    });
    new CfnOutput(this, "RecordsDistributionDomainName", {
      value: this.distribution.distributionDomainName,
    });
    new CfnOutput(this, "RecordsCertificateArn", { value: certificate.certificateArn });
  }
}
