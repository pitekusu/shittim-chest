import { App, Tags, Validations } from "aws-cdk-lib";
import { runInNewContext } from "node:vm";
import { Match, Template } from "aws-cdk-lib/assertions";
import { AwsSolutionsChecks } from "cdk-nag";
import { describe, expect, test } from "vitest";

import { RecordsEdgeStack } from "../lib/records-edge-stack";

function synthesize(): {
  readonly checks: AwsSolutionsChecks;
  readonly stack: RecordsEdgeStack;
  readonly template: Template;
} {
  const app = new App();
  const stack = new RecordsEdgeStack(app, "RecordsEdge", {
    env: { account: "000000000000", region: "us-east-1" },
    stackName: "ShittimChest-Prod-RecordsEdge",
    terminationProtection: true,
  });
  Tags.of(stack).add("Project", "shittim-chest");
  Tags.of(stack).add("Environment", "production");
  Tags.of(stack).add("ManagedBy", "cdk");
  const checks = new AwsSolutionsChecks(app, { verbose: true });
  Validations.of(app).addPlugins(checks);
  app.synth();
  return { checks, stack, template: Template.fromStack(stack) };
}

describe("RecordsEdgeStack", () => {
  test("creates a retained private versioned web bucket behind OAC", () => {
    const { stack, template } = synthesize();

    expect(stack.terminationProtection).toBe(true);
    template.hasResourceProperties("AWS::S3::Bucket", {
      BucketName: "shittim-chest-production-records-web-000000000000",
      BucketEncryption: Match.anyValue(),
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      VersioningConfiguration: { Status: "Enabled" },
    });
    template.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
    const serialized = JSON.stringify(template.toJSON());
    expect(serialized).not.toContain("WebsiteConfiguration");
    expect(serialized).not.toContain("AWS::CloudFront::CloudFrontOriginAccessIdentity");
  });

  test("separates same-origin API and immutable asset cache behavior", () => {
    const { template } = synthesize();

    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        Aliases: [{ Ref: "RecordsPublicHostname" }],
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({ PathPattern: "/records/*", AllowedMethods: ["GET", "HEAD"], FunctionAssociations: Match.absent() }),
          Match.objectLike({ PathPattern: "/og/*", AllowedMethods: ["GET", "HEAD"], FunctionAssociations: Match.absent() }),
          Match.objectLike({
            PathPattern: "/api/*",
            AllowedMethods: ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"],
            CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
            OriginRequestPolicyId: "b689b0a8-53d0-40ab-baf2-68738e2966ac",
          }),
          Match.objectLike({ PathPattern: "/assets/*" }),
        ]),
        DefaultRootObject: "index.html",
        HttpVersion: "http2and3",
        IPV6Enabled: true,
        PriceClass: "PriceClass_200",
        ViewerCertificate: Match.objectLike({ MinimumProtocolVersion: "TLSv1.3_2025" }),
      }),
    });
    const serialized = JSON.stringify(template.toJSON());
    expect(serialized).not.toContain("TLSv1.2_2021");
  });

  test("rewrites only extensionless SPA routes and preserves API and assets", () => {
    const { template } = synthesize();
    const functions = template.findResources("AWS::CloudFront::Function");
    const code = JSON.stringify(functions);

    expect(code).toContain('uri === \\"/api\\"');
    expect(code).toContain('uri.indexOf(\\"/api/\\")');
    expect(code).toContain('uri.indexOf(\\"/assets/\\")');
    expect(code).toContain('request.uri = \\"/index.html\\"');
  });

  test("serves public initial HTML without changing other URI or query handling", () => {
    const { template } = synthesize();
    const [rewrite] = Object.values(template.findResources("AWS::CloudFront::Function"));
    if (rewrite === undefined) throw new Error("SPA rewrite function is missing");
    const handler = runInNewContext(`${rewrite.Properties.FunctionCode}; handler`) as
      (event: { request: { uri: string; querystring: object; headers: object } }) => object;
    for (const [uri, rewritten] of [
      ["/terms", "/terms/index.html"],
      ["/terms/", "/terms/index.html"],
      ["/terms/extra", "/index.html"],
      ["/terms/index.html", "/terms/index.html"],
      ["/privacy-policy", "/privacy-policy/index.html"],
      ["/privacy-policy/", "/privacy-policy/index.html"],
      ["/data-deletion", "/data-deletion/index.html"],
      ["/data-deletion/", "/data-deletion/index.html"],
      ["/", "/index.html"],
      ["/login", "/index.html"],
      ["/admin", "/index.html"],
      ["/privacy-policy/extra", "/index.html"],
      ["/design-system", "/design-system/index.html"],
      ["/design-system/", "/design-system/index.html"],
      ["/design-system/index.html", "/design-system/index.html"],
      ["/design-system/extra", "/index.html"],
      ["/design-systematic", "/index.html"],
      ["/records/" + "r".repeat(43), "/index.html"],
      ["/api", "/api"],
      ["/api/v1/session", "/api/v1/session"],
      ["/assets/main.js", "/assets/main.js"],
      ["/.well-known/assetlinks.json", "/.well-known/assetlinks.json"],
      ["/privacy-policy/index.html", "/privacy-policy/index.html"],
    ]) {
      const request = { uri: uri!, querystring: { lang: { value: "ja" } }, headers: { accept: { value: "text/html" } } };
      expect(handler({ request })).toEqual({ ...request, uri: rewritten });
    }
  });

  test("only frames the Activity entry, never another SPA route or the API", () => {
    const { template } = synthesize();
    const rewrite = Object.values(template.findResources("AWS::CloudFront::Function")).find(
      (fn) => fn.Properties.Name.endsWith("activity-rewrite"),
    )!;
    const handler = runInNewContext(`${rewrite.Properties.FunctionCode}; handler`) as
      (event: { request: { uri: string } }) => { uri?: string; statusCode?: number };
    for (const uri of ["/activity", "/activity/", "/activity/index.html"]) {
      expect(handler({ request: { uri } }).uri).toBe("/activity/index.html");
    }
    for (const uri of ["/activity/admin", "/activity/assets/../index.html", "/activity/api/state",
      "/activity/activity-media/index.mp4", "/index.html"]) {
      expect(handler({ request: { uri } }).statusCode).toBe(404);
    }
    for (const file of ["a-B.mp4", "a.vtt", "a.js", "a.woff2", "a.css", "a.webp"]) {
      expect(handler({ request: { uri: "/activity/assets/" + file } }).uri).toBe("/assets/" + file);
    }
    const config = Object.values(template.findResources("AWS::CloudFront::Distribution"))[0]!.Properties.DistributionConfig;
    const normal = config.DefaultCacheBehavior.ResponseHeadersPolicyId;
    const framed = [];
    for (const behavior of config.CacheBehaviors) {
      if (JSON.stringify(behavior.ResponseHeadersPolicyId) !== JSON.stringify(normal)) {
        framed.push(behavior.PathPattern);
      }
    }
    expect(framed).toEqual(["/activity", "/activity/*"]);
    const policies = Object.values(template.findResources("AWS::CloudFront::ResponseHeadersPolicy"));
    const headers = policies.map((policy) => policy.Properties.ResponseHeadersPolicyConfig)
      .find((policy) => policy.Name.endsWith("-activity")).SecurityHeadersConfig;
    expect(headers.FrameOptions).toBeUndefined();
    expect(headers.ContentSecurityPolicy.ContentSecurityPolicy).toContain("frame-ancestors https://discord.com ");
    expect(headers.ContentSecurityPolicy.ContentSecurityPolicy).toContain("media-src 'self' blob:;");
    expect(headers.ContentSecurityPolicy.ContentSecurityPolicy).not.toMatch(/unsafe-|\*/);
    template.hasResourceProperties("AWS::CloudFront::OriginRequestPolicy", {
      OriginRequestPolicyConfig: Match.objectLike({
        CookiesConfig: { CookieBehavior: "none" }, QueryStringsConfig: { QueryStringBehavior: "none" },
        HeadersConfig: { HeaderBehavior: "whitelist", Headers: ["Content-Type"] },
      }),
    });
  });

  test("sets exact domain parameters, certificate, aliases, and security headers", () => {
    const { template } = synthesize();
    const json = template.toJSON();
    const serialized = JSON.stringify(json);

    for (const parameter of [
      "RecordsPublicHostname",
      "RecordsHostedZoneId",
      "RecordsApiOriginDomain",
      "RecordsMediaOriginDomain",
      "RecordsMemorialUploadOriginDomain",
    ]) {
      expect(json.Parameters[parameter].Default).toBeUndefined();
    }
    expect(json.Parameters.RecordsMemorialUploadOriginDomain).toMatchObject({
      AllowedPattern:
        "^shittim-chest-production-records-memorial-upload-[0-9]{12}\\.s3\\.ap-northeast-1\\.amazonaws\\.com$",
      Type: "String",
    });
    template.resourceCountIs("AWS::CertificateManager::Certificate", 1);
    template.hasResourceProperties("AWS::CertificateManager::Certificate", {
      KeyAlgorithm: "EC_prime256v1",
    });
    template.resourceCountIs("AWS::Route53::RecordSet", 2);
    template.resourcePropertiesCountIs(
      "AWS::Route53::RecordSet",
      {
        Name: {
          "Fn::Join": ["", [{ Ref: "RecordsPublicHostname" }, "."]],
        },
      },
      2,
    );
    expect(serialized).toContain("ContentSecurityPolicy");
    expect(serialized).not.toContain("unsafe-eval");
    expect(serialized).toContain("StrictTransportSecurity");
    expect(serialized).toContain("Permissions-Policy");
    expect(serialized).toContain("RecordsMediaOriginDomain");
    expect(serialized).toContain("RecordsMemorialUploadOriginDomain");
    const policies = template.findResources("AWS::CloudFront::ResponseHeadersPolicy");
    const csp = Object.values(policies)[0]?.Properties.ResponseHeadersPolicyConfig
      .SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy;
    expect(csp).toEqual({
      "Fn::Join": [
        "",
        [
          "default-src 'self'; base-uri 'self'; connect-src 'self' https://",
          { Ref: "RecordsMemorialUploadOriginDomain" },
          "; font-src 'self'; img-src 'self' data: https://",
          { Ref: "RecordsMediaOriginDomain" },
          "; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'",
        ],
      ],
    });
  });

  test("publishes only operational edge outputs", () => {
    const { template } = synthesize();
    const outputs = template.toJSON().Outputs;

    expect(Object.keys(outputs).sort()).toEqual([
      "RecordsCertificateArn",
      "RecordsDistributionDomainName",
      "RecordsDistributionId",
      "RecordsPublicOrigin",
      "RecordsWebBucketName",
    ]);
  });

  test("has no unacknowledged AWS Solutions findings", () => {
    const { checks, stack } = synthesize();

    expect(checks.validateScope(stack).success).toBe(true);
  });
});
