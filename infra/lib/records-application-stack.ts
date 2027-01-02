import {
  ArnFormat,
  CfnParameter,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
  Token,
  Validations,
  aws_apigateway as apigateway,
  aws_apigatewayv2 as apigatewayv2,
  aws_apigatewayv2_integrations as integrations,
  aws_dynamodb as dynamodb,
  aws_events as events,
  aws_events_targets as eventTargets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as eventSources,
  aws_logs as logs,
  aws_s3 as s3,
  aws_ssm as ssm,
  aws_sqs as sqs,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { activityMediaKeys, scheduleActivityNotices } from "./activity-schedule";

export interface RecordsApplicationStackProps extends StackProps {}

const BACKFILL_FUNCTION_NAME = "shittim-chest-production-records-backfill";
const ADMIN_CONFIG_FUNCTION_NAME = "shittim-chest-production-records-admin-config";
const ADMIN_STATUS_FUNCTION_NAME = "shittim-chest-production-records-admin-status";
const MOMOTALK_COLLECTOR_FUNCTION_NAME = "shittim-chest-production-records-momotalk-collector";
const MOMOTALK_WORKER_FUNCTION_NAME = "shittim-chest-production-records-momotalk-worker";
const MOMOTALK_ANNOUNCEMENT_FUNCTION_NAME = "shittim-chest-production-records-momotalk-announcement";
const ROSTER_ANNOUNCEMENT_FUNCTION_NAME = "shittim-chest-production-records-roster-announcement";
const AUTH_FUNCTION_NAME = "shittim-chest-production-records-auth";
const COST_FUNCTION_NAME = "shittim-chest-production-records-cost";
const SPEND_NOTICE_FUNCTION_NAME = "shittim-chest-production-records-spend-notice";
const SPEND_CONTROL = "CONTROL#OPENAI_SPEND";
const SPEND_RECEIPTS = "OPENAI_SPEND#ANNOUNCEMENTS";
const INSPECTOR_TRANSLATION_FUNCTION_NAME =
  "shittim-chest-production-records-inspector-translation";
const MEMORIAL_API_FUNCTION_NAME = "shittim-chest-production-records-memorial-api";
// Give the first owner-state lookup one vCPU during cold starts.
const MEMORIAL_API_MEMORY_MB = 1769;
const MEMORIAL_WORKER_FUNCTION_NAME = "shittim-chest-production-records-memorial-worker";
const RANKING_FUNCTION_NAME = "shittim-chest-production-records-ranking";
const READ_FUNCTION_NAME = "shittim-chest-production-records-read";
const ACTIVITY_FUNCTION_NAME = "shittim-chest-production-records-activity";
const ACTIVITY_NOTICE_FUNCTION_NAME = "shittim-chest-production-records-tv-notice";
const OGP_FUNCTION_NAME = "shittim-chest-production-records-ogp";
const MOBILE_PUSH_FUNCTION_NAME = "shittim-chest-production-records-mobile-push-worker";
const ILLUSTRATION_WORKER_NAME = "shittim-chest-production-records-illustration-worker";
const MOBILE_DEBATE_FUNCTION_NAME = "shittim-chest-production-records-mobile-debate-api";
const DEBATE_ATTACHMENT_CLEANUP_FUNCTION_NAME = "shittim-chest-production-records-debate-attachment-cleanup";
const FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME =
  "/shittim-chest/production/records/firebase/service-account";
const MODERATOR_TOKEN_PARAMETER_NAME =
  "/shittim-chest/production/discord/moderator/token";
const GALLERY_TABLE_KEY = "GACHA#GALLERY#*";
const GALLERY_ORIGINAL_PREFIX = "student-gacha/results";
const GALLERY_THUMBNAIL_PREFIX = "student-gacha/thumbnails/v1";
// Keep the previous catalog readable during the Lambda alias transition and rollback.
const GALLERY_SCHOOL_CATALOG_KEYS = [
  "student-gacha/assets/blue_archive_school_logos.zip",
  "student-gacha/assets/blue_archive_school_logos_mnc_v1.zip",
] as const;
const GALLERY_ROSTER_KEY = "student-gacha/roster/blue_archive_characters_with_npcs.json";

export class RecordsApplicationStack extends Stack {
  public readonly projectorFunction: lambda.Function;
  public readonly backfillFunction: lambda.Function;
  public readonly adminConfigFunction: lambda.Function;
  public readonly adminStatusFunction: lambda.Function;
  public readonly authFunction: lambda.Function;
  public readonly costFunction: lambda.Function;
  public readonly inspectorTranslationFunction: lambda.Function;
  public readonly memorialApiFunction: lambda.Function;
  public readonly memorialWorkerFunction: lambda.Function;
  public readonly rankingFunction: lambda.Function;
  public readonly readFunction: lambda.Function;
  public readonly ogpFunction: lambda.Function;
  public readonly mobilePushFunction: lambda.Function;
  public readonly mobileDebateFunction: lambda.Function;

  public constructor(
    scope: Construct,
    id: string,
    props: RecordsApplicationStackProps,
  ) {
    super(scope, id, props);
    const nagAccount = Token.isUnresolved(this.account) ? "<AWS::AccountId>" : this.account;

    const sourceTableName = new CfnParameter(this, "SourceDebateTableName", {
      type: "String",
      default: "shittim-chest-production",
      allowedPattern: "^[A-Za-z0-9_.-]{3,255}$",
    });
    const sourceTableStreamArn = new CfnParameter(this, "SourceDebateTableStreamArn", {
      type: "String",
      allowedPattern: "^arn:[^:]+:dynamodb:[^:]+:[0-9]{12}:table/[^/]+/stream/.+$",
    });
    const bundleBucketName = new CfnParameter(this, "RecordsBundleBucketName", {
      type: "String",
      allowedPattern: "^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$",
    });
    const bundleObjectKey = new CfnParameter(this, "RecordsBundleObjectKey", {
      type: "String",
      minLength: 1,
    });
    const bundleObjectVersion = new CfnParameter(this, "RecordsBundleObjectVersion", {
      type: "String",
      minLength: 1,
    });
    const bundleCodeSha256 = new CfnParameter(this, "RecordsBundleCodeSha256", {
      type: "String",
      allowedPattern: "^[A-Za-z0-9+/]{43}=$",
      description: "Base64-encoded SHA-256 of the immutable Records Lambda bundle",
    });
    const recordsPublicHostname = new CfnParameter(this, "RecordsPublicHostname", {
      type: "String",
      allowedPattern: "^[a-z0-9.-]+$",
      description: "Exact Records public hostname used for read-only distribution discovery",
    });
    const legacyRuntimeConfigVersion = new CfnParameter(
      this,
      "LegacyRuntimeConfigVersion",
      {
        type: "String",
        allowedPattern: "^v[0-9]{4}$",
        description: "Exact version currently bound to the production Runtime stack",
      },
    );
    const mobileDebateEnabled = new CfnParameter(this, "MobileDebateEnabled", {
      type: "String", default: "false", allowedValues: ["false", "true"],
      description: "Enable new Android submissions only after compatible Core deployment",
    });
    const debateFollowUpsEnabled = new CfnParameter(this, "DebateFollowUpsEnabled", {
      type: "String", default: "false", allowedValues: ["false", "true"],
      description: "Enable follow-up admission and Discord controls after compatible Core deployment",
    });
    const mobileDebateChannel = new CfnParameter(this, "MobileDebateChannelId", {
      type: "String", default: "", allowedPattern: "^$|^[0-9]{17,20}$",
      description: "One normal text channel from the existing Core allowlist; required when enabled",
      noEcho: true,
    });

    const sourceTable = dynamodb.Table.fromTableAttributes(this, "SourceDebateTable", {
      tableName: sourceTableName.valueAsString,
      tableStreamArn: sourceTableStreamArn.valueAsString,
    });
    const archiveTable = dynamodb.Table.fromTableName(
      this,
      "ArchiveTable",
      "shittim-chest-production-records",
    );
    const statisticsTable = dynamodb.Table.fromTableName(
      this,
      "StatisticsTable",
      "shittim-chest-production-records-statistics",
    );
    const sessionTable = dynamodb.Table.fromTableName(
      this,
      "SessionTable",
      "shittim-chest-production-records-sessions",
    );
    const mediaBucket = s3.Bucket.fromBucketName(
      this,
      "MediaBucket",
      `shittim-chest-production-records-media-${this.account}`,
    );
    const memorialUploadBucket = s3.Bucket.fromBucketName(
      this,
      "MemorialUploadBucket",
      `shittim-chest-production-records-memorial-upload-${this.account}`,
    );
    const repositoryArn = this.formatArn({
      service: "ecr",
      resource: "repository",
      resourceName: "shittim-chest",
    });
    const projectorDlq = sqs.Queue.fromQueueArn(
      this,
      "ProjectorDlq",
      this.formatArn({
        service: "sqs",
        resource: "shittim-chest-production-records-projector-dlq",
      }),
    );
    const memorialGenerationDlq = sqs.Queue.fromQueueArn(
      this,
      "MemorialGenerationDlq",
      this.formatArn({
        service: "sqs",
        resource: "shittim-chest-production-records-memorial-generation-dlq",
      }),
    );
    const memorialGenerationQueue = sqs.Queue.fromQueueArn(
      this,
      "MemorialGenerationQueue",
      this.formatArn({
        service: "sqs",
        resource: "shittim-chest-production-records-memorial-generation",
      }),
    );
    const bundleBucket = s3.Bucket.fromBucketName(
      this,
      "RecordsBundleBucket",
      bundleBucketName.valueAsString,
    );
    const momotalkQueue = sqs.Queue.fromQueueArn(this, "MomotalkGenerationQueue", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-momotalk-generation",
    }));
    const illustrationQueue = sqs.Queue.fromQueueArn(this, "IllustrationQueue", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-illustration.fifo",
    }));
    const illustrationDlq = sqs.Queue.fromQueueArn(this, "IllustrationDlq", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-illustration-dlq.fifo",
    }));
    const momotalkDlq = sqs.Queue.fromQueueArn(this, "MomotalkGenerationDlq", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-momotalk-generation-dlq",
    }));
    const mobilePushQueue = sqs.Queue.fromQueueArn(this, "MobilePushQueue", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-mobile-push.fifo",
    }));
    const mobilePushDlq = sqs.Queue.fromQueueArn(this, "MobilePushDlq", this.formatArn({
      service: "sqs", resource: "shittim-chest-production-records-mobile-push-dlq.fifo",
    }));
    const code = lambda.Code.fromBucket(
      bundleBucket,
      bundleObjectKey.valueAsString,
      bundleObjectVersion.valueAsString,
    );
    const identityParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "IdentityHmacParameter",
      {
        parameterName: "/shittim-chest/production/records/identity-hmac-key",
      },
    );
    const presentationParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "PresentationParameter",
      {
        parameterName: "/shittim-chest/production/records/presentation/v0001",
      },
    );
    const oauthConfigParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "OauthConfigParameter",
      {
        parameterName: "/shittim-chest/production/records/discord/oauth/v0001",
      },
    );
    const oauthClientSecretParameter =
      ssm.StringParameter.fromSecureStringParameterAttributes(
        this,
        "OauthClientSecretParameter",
        {
          parameterName: "/shittim-chest/production/records/discord/client-secret",
        },
      );
    const sessionKeyParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "SessionKeyParameter",
      {
        parameterName: "/shittim-chest/production/records/session-key",
      },
    );
    const openaiAdminKeyParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "OpenAiAdminKeyParameter",
      {
        parameterName: "/shittim-chest/production/records/openai/admin-key",
      },
    );
    const openaiProjectIdParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "OpenAiProjectIdParameter",
      {
        parameterName: "/shittim-chest/production/records/openai/project-id",
      },
    );
    const inspectorTranslationApiKeyParameter =
      ssm.StringParameter.fromSecureStringParameterAttributes(
        this,
        "InspectorTranslationApiKeyParameter",
        {
          parameterName:
            "/shittim-chest/production/records/openai/inspector-translation-api-key",
        },
      );
    const memorialApiKeyParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "MemorialApiKeyParameter",
      {
        parameterName: "/shittim-chest/production/records/openai/memorial-api-key",
      },
    );
    const adminDiscordIdParameter = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      "AdminDiscordIdParameter",
      {
        parameterName: "/shittim-chest/production/records/admin/discord-user-id",
      },
    );

    const recordLinkNotifications = {
      publicHostname: recordsPublicHostname.valueAsString,
      runtimeConfigParameterName: `/shittim-chest/production/runtime/${legacyRuntimeConfigVersion.valueAsString}`,
      moderatorTokenParameterName: MODERATOR_TOKEN_PARAMETER_NAME,
    };
    this.projectorFunction = this.functionWithRole({
      id: "ProjectorFunction",
      functionName: "shittim-chest-production-records-projector",
      handler: "shittim_records.lambda_handlers.projector_handler",
      code,
      timeout: Duration.minutes(1),
      reservedConcurrentExecutions: 1,
      sourceTable,
      archiveTable,
      statisticsTable,
      identityParameter,
      presentationParameter,
      allowScan: false,
      allowAffectionProjection: true,
      recordLinkNotifications,
    });
    const illustrationWorker = this.functionWithRole({
      id: "IllustrationWorkerFunction", functionName: ILLUSTRATION_WORKER_NAME,
      handler: "shittim_records.lambda_handlers.illustration_handler", code,
      timeout: Duration.minutes(6), memorySize: 1024, reservedConcurrentExecutions: 2,
      sourceTable, archiveTable, statisticsTable, identityParameter, presentationParameter,
      onlyDebatePartitions: true,
      allowScan: false, allowAffectionProjection: false, recordLinkNotifications,
    });
    illustrationQueue.grantSendMessages(this.projectorFunction);
    illustrationWorker.addEventSource(new eventSources.SqsEventSource(illustrationQueue, {
      batchSize: 1, maxConcurrency: 2, reportBatchItemFailures: true,
    }));
    illustrationWorker.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    illustrationWorker.addEnvironment("ILLUSTRATION_API_KEY_PARAMETER", memorialApiKeyParameter.parameterName);
    illustrationWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["ssm:GetParameters"], resources: [memorialApiKeyParameter.parameterArn],
    }));
    illustrationWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["dynamodb:GetItem", "dynamodb:PutItem"], resources: [statisticsTable.tableArn],
      conditions: {
        "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["WINNER_ILLUSTRATION"] },
        Null: { "dynamodb:LeadingKeys": "false" },
      },
    }));
    illustrationWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject"], resources: [
        mediaBucket.arnForObjects("participants/participant-a/memorial-reference.png"),
        mediaBucket.arnForObjects("participants/participant-b/memorial-reference.webp"),
        mediaBucket.arnForObjects("participants/participant-c/memorial-reference.webp"),
      ],
    }));
    illustrationWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject", "s3:PutObject"],
      resources: [mediaBucket.arnForObjects("winner-illustrations/*")],
    }));
    illustrationWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:ListBucket"], resources: [mediaBucket.bucketArn],
      conditions: {
        StringLike: { "s3:prefix": "winner-illustrations/*.webp" },
        NumericLessThanEquals: { "s3:max-keys": 1 },
      },
    }));
    illustrationWorker.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(["arn:aws", "arn:<AWS::Partition>"].map(partition => [
        `AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-media-${nagAccount}/winner-illustrations/*]`,
        "The worker handles only immutable generated illustrations for validated records.",
      ])),
    );
    for (const fn of [this.projectorFunction, illustrationWorker]) {
      fn.addEnvironment("RECORDS_DEBATE_FOLLOW_UPS_ENABLED", debateFollowUpsEnabled.valueAsString);
      fn.addEnvironment("MOBILE_PUSH_QUEUE_URL", mobilePushQueue.queueUrl);
      mobilePushQueue.grantSendMessages(fn);
      fn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["dynamodb:PutItem"],
        resources: [statisticsTable.tableArn],
        conditions: {
          StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
          "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_OUTBOX"] },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }));
    }
    this.projectorFunction.addEventSource(
      new eventSources.DynamoEventSource(sourceTable, {
        startingPosition: lambda.StartingPosition.TRIM_HORIZON,
        batchSize: 1,
        bisectBatchOnError: true,
        maxRecordAge: Duration.hours(1),
        onFailure: new eventSources.SqsDlq(projectorDlq),
        reportBatchItemFailures: true,
        retryAttempts: 3,
        filters: [
          lambda.FilterCriteria.filter({
            eventName: lambda.FilterRule.isEqual("MODIFY"),
            dynamodb: {
              NewImage: {
                record_type: { S: lambda.FilterRule.isEqual("debate_meta") },
                current_phase: { S: lambda.FilterRule.isEqual("completed") },
              },
            },
          }),
          lambda.FilterCriteria.filter({
            eventName: lambda.FilterRule.or("INSERT", "MODIFY"),
            dynamodb: {
              Keys: {
                PK: {
                  S: lambda.FilterRule.beginsWith("AFFECTION#REQUESTER#"),
                },
                SK: { S: lambda.FilterRule.isEqual("PROFILE") },
              },
              // The Projector validates the schema so new versions cannot be silently filtered out.
              NewImage: {
                record_type: { S: lambda.FilterRule.isEqual("affection_profile") },
              },
            },
          }),
          lambda.FilterCriteria.filter({
            eventName: lambda.FilterRule.isEqual("REMOVE"),
            dynamodb: {
              Keys: {
                PK: {
                  S: lambda.FilterRule.beginsWith("AFFECTION#REQUESTER#"),
                },
                SK: { S: lambda.FilterRule.isEqual("PROFILE") },
              },
            },
          }),
          lambda.FilterCriteria.filter({
            eventName: lambda.FilterRule.isEqual("INSERT"),
            dynamodb: {
              Keys: {
                PK: { S: lambda.FilterRule.beginsWith("GACHA#GUILD#") },
                SK: { S: lambda.FilterRule.beginsWith("RESULT#") },
              },
            },
          }),
        ],
      }),
    );
    Validations.of(this.projectorFunction.role!).acknowledge({
      id: "AwsSolutions-IAM5[Resource::*]",
      reason:
        "dynamodb:ListStreams does not support resource-level permissions; the event source mapping is separately bound to one exact stream ARN.",
    });

    this.backfillFunction = this.functionWithRole({
      id: "BackfillFunction",
      functionName: BACKFILL_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.backfill_handler",
      code,
      timeout: Duration.minutes(15),
      sourceTable,
      archiveTable,
      statisticsTable,
      identityParameter,
      presentationParameter,
      allowScan: true,
      allowAffectionProjection: false,
    });
    for (const fn of [this.projectorFunction, illustrationWorker, this.backfillFunction]) {
      fn.addEnvironment("ILLUSTRATION_QUEUE_URL", illustrationQueue.queueUrl);
      fn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["sqs:GetQueueAttributes"], resources: [illustrationQueue.queueArn],
      }));
    }
    for (const worker of [this.projectorFunction, this.backfillFunction]) {
      worker.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
      worker.addEnvironment("OAUTH_CONFIG_PARAMETER_NAME", oauthConfigParameter.parameterName);
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["ssm:GetParameters"],
        resources: [oauthConfigParameter.parameterArn],
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["dynamodb:GetItem"],
        resources: [sourceTable.tableArn],
        conditions: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["GACHA#OFFER#*"] },
          "ForAllValues:StringEquals": {
            "dynamodb:Attributes": ["PK", "SK", "guild_id", "state", "owner_key"],
          },
          StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
          Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
        },
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["dynamodb:GetItem"],
        resources: [statisticsTable.tableArn],
        conditions: {
          "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["AFFECTION#PROFILE"] },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [statisticsTable.tableArn],
        conditions: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": [GALLERY_TABLE_KEY] },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: GALLERY_SCHOOL_CATALOG_KEYS.map((key) => `${mediaBucket.bucketArn}/${key}`),
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["s3:GetObjectVersion"],
        resources: [`${mediaBucket.bucketArn}/${GALLERY_ORIGINAL_PREFIX}/*`],
      }));
      worker.addToRolePolicy(new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [`${mediaBucket.bucketArn}/${GALLERY_THUMBNAIL_PREFIX}/*`],
      }));
      worker.role!.node.addMetadata(
        Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
        Object.fromEntries(["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) =>
          [GALLERY_ORIGINAL_PREFIX, GALLERY_THUMBNAIL_PREFIX].map((prefix) => [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-media-${nagAccount}/${prefix}/*]`,
            "Student gacha projection reads immutable originals and writes only derived thumbnails.",
          ]),
        )),
      );
    }

    this.authFunction = this.httpFunctionWithRole({
      id: "AuthFunction",
      functionName: AUTH_FUNCTION_NAME,
      handler: "shittim_records.auth_handler.auth_handler",
      code,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 2,
      environment: {
        SESSION_TABLE_NAME: sessionTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        IDENTITY_HMAC_PARAMETER_NAME: identityParameter.parameterName,
        ADMIN_DISCORD_USER_ID_PARAMETER_NAME: adminDiscordIdParameter.parameterName,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
        OAUTH_CLIENT_SECRET_PARAMETER_NAME: oauthClientSecretParameter.parameterName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: [
            "dynamodb:GetItem",
            "dynamodb:PutItem",
            "dynamodb:UpdateItem",
            "dynamodb:DeleteItem",
            "dynamodb:TransactWriteItems",
          ],
          resources: [sessionTable.tableArn],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:ConditionCheckItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_DEVICE"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [
            identityParameter.parameterArn,
            adminDiscordIdParameter.parameterArn,
            oauthConfigParameter.parameterArn,
            oauthClientSecretParameter.parameterArn,
            sessionKeyParameter.parameterArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:PutObject"],
          resources: [`${mediaBucket.bucketArn}/requesters/*`],
        }),
      ],
    });
    this.authFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].map((partition) => [
          `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
            `shittim-chest-production-records-media-${nagAccount}/requesters/*]`,
          "OAuth avatar caching is restricted to opaque object keys below the requester media prefix.",
        ]),
      ),
    );
    this.mobilePushFunction = this.httpFunctionWithRole({
      id: "MobilePushFunction",
      functionName: MOBILE_PUSH_FUNCTION_NAME,
      handler: "shittim_records.mobile_notification_handlers.handler",
      code,
      timeout: Duration.minutes(2),
      memorySize: 1024,
      reservedConcurrentExecutions: 1,
      environment: {
        MOBILE_PUSH_QUEUE_URL: mobilePushQueue.queueUrl,
        FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        SESSION_TABLE_NAME: sessionTable.tableName,
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["MOBILE_PUSH_DEVICE", "MOBILE_PUSH_OUTBOX", "MOBILE_PUSH_DELIVERY#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_DELIVERY#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": [
              "PK", "SK", "record_id", "record_type", "requester_display_name",
            ] },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [this.formatArn({
            service: "ssm", resource: "parameter",
            resourceName: FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME.slice(1),
          })],
        }),
      ],
    });
    mobilePushQueue.grantSendMessages(this.mobilePushFunction);
    this.mobilePushFunction.addEventSource(new eventSources.SqsEventSource(mobilePushQueue, {
      batchSize: 1,
      reportBatchItemFailures: true,
      // FIFO uses a single message group; SQS maximumConcurrency cannot be set below 2.
    }));
    this.mobilePushFunction.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.minutes(1) });
    const mobilePushSweepRule = new events.Rule(this, "MobilePushSweepRule", {
      description: "Recover pending Android record notifications every minute",
      schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new eventTargets.LambdaFunction(this.mobilePushFunction, {
        retryAttempts: 0, maxEventAge: Duration.minutes(1),
      })],
    });
    this.rankingFunction = this.httpFunctionWithRole({
      id: "RankingFunction",
      functionName: RANKING_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.ranking_handler",
      code,
      timeout: Duration.seconds(60),
      reservedConcurrentExecutions: 1,
      environment: {
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [`${archiveTable.tableArn}/index/gsi1`],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": [
                "AFFECTION#PROFILE",
                "RANKING#AFFECTION#CATALOG",
              ],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:BatchGetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["AFFECTION#PROFILE"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"],
            },
            "ForAllValues:StringEquals": {
              "dynamodb:Attributes": [
                "PK", "SK", "schema_version", "record_type", "requester_key",
                "cycle", "reset_to_cycle", "participant", "unlocked_participant",
              ],
            },
            StringEquals: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["RANKING#AFFECTION"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["RANKING#AFFECTION#GEN#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["RANKING#AFFECTION#CATALOG"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:BatchWriteItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["RANKING#AFFECTION#GEN#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            StringEquals: {
              "dynamodb:EnclosingOperation": "TransactWriteItems",
            },
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": [
                "AFFECTION#PROFILE",
                "RANKING#WINS",
                "RANKING#REQUESTS",
                "RANKING#AFFECTION",
                "RANKING#AFFECTION#CATALOG",
                "AFFECTION#SEED",
              ],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      ],
    });
    this.rankingFunction.configureAsyncInvoke({
      retryAttempts: 0,
    });
    const rankingSchedule = new events.Rule(this, "RankingSchedule", {
      description: "Rebuild the Records ranking snapshots every 15 minutes",
      schedule: events.Schedule.rate(Duration.minutes(15)),
      targets: [
        new eventTargets.LambdaFunction(this.rankingFunction, {
          retryAttempts: 0,
        }),
      ],
    });
    this.costFunction = this.httpFunctionWithRole({
      id: "CostFunction",
      functionName: COST_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.cost_handler",
      code,
      timeout: Duration.minutes(5),
      reservedConcurrentExecutions: 1,
      environment: {
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        SOURCE_TABLE_NAME: sourceTable.tableName,
        SPEND_NOTICE_FUNCTION_NAME,
        OPENAI_ADMIN_KEY_PARAMETER_NAME: openaiAdminKeyParameter.parameterName,
        OPENAI_PROJECT_ID_PARAMETER_NAME: openaiProjectIdParameter.parameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["ce:GetCostAndUsage"],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
          resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [SPEND_CONTROL] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [
            openaiAdminKeyParameter.parameterArn,
            openaiProjectIdParameter.parameterArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["COLLECTOR#COST", SPEND_RECEIPTS],
            },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            StringEquals: {
              "dynamodb:EnclosingOperation": "TransactWriteItems",
            },
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["COST#DAILY", "FX#DAILY", "COLLECTOR#COST"],
            },
          },
        }),
      ],
    });
    Validations.of(this.costFunction.role!).acknowledge({
      id: "AwsSolutions-IAM5[Resource::*]",
      reason:
        "Cost Explorer GetCostAndUsage does not support resource-level permissions. DynamoDB access is restricted to the cost ledger, spend control and delivery receipts.",
    });
    this.costFunction.configureAsyncInvoke({
      retryAttempts: 0,
    });
    const awsFxCostSchedule = new events.Rule(this, "AwsFxCostSchedule", {
      description: "Collect Project-tagged AWS costs and USD/JPY rates daily at 12:17 JST",
      schedule: events.Schedule.cron({ minute: "17", hour: "3" }),
      targets: [
        new eventTargets.LambdaFunction(this.costFunction, {
          event: events.RuleTargetInput.fromObject({ mode: "aws_fx" }),
          retryAttempts: 0,
        }),
      ],
    });
    const openAiCostSchedule = new events.Rule(this, "OpenAiCostSchedule", {
      description: "Collect project-scoped OpenAI organization costs hourly at minute 37",
      schedule: events.Schedule.cron({ minute: "37" }),
      targets: [
        new eventTargets.LambdaFunction(this.costFunction, {
          event: events.RuleTargetInput.fromObject({ mode: "openai" }),
          retryAttempts: 0,
        }),
      ],
    });
    const openAiSpendSchedule = new events.Rule(this, "OpenAiSpendSchedule", {
      description: "Check organization OpenAI spend every 5 minutes",
      schedule: events.Schedule.cron({ minute: "0/5" }),
      targets: [
        new eventTargets.LambdaFunction(this.costFunction, {
          event: events.RuleTargetInput.fromObject({ mode: "openai_spend" }),
          retryAttempts: 0,
        }),
      ],
    });
    this.inspectorTranslationFunction = this.httpFunctionWithRole({
      id: "InspectorTranslationFunction",
      functionName: INSPECTOR_TRANSLATION_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.inspector_translation_handler",
      code,
      timeout: Duration.minutes(5),
      reservedConcurrentExecutions: 1,
      environment: {
        ECR_REPOSITORY_NAME: "shittim-chest",
        INSPECTOR_TRANSLATION_API_KEY_PARAMETER_NAME:
          inspectorTranslationApiKeyParameter.parameterName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["ecr:DescribeImages"],
          resources: [repositoryArn],
        }),
        new iam.PolicyStatement({
          actions: ["inspector2:ListFindings"],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [inspectorTranslationApiKeyParameter.parameterArn],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:BatchGetItem", "dynamodb:PutItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["ADMIN#INSPECTOR_TRANSLATION"],
            },
            Null: {
              "dynamodb:LeadingKeys": "false",
            },
          },
        }),
      ],
    });
    Validations.of(this.inspectorTranslationFunction.role!).acknowledge({
      id: "AwsSolutions-IAM5[Resource::*]",
      reason:
        "Inspector ListFindings does not support resource-level permissions; ECR, SSM, and DynamoDB access remains bound to exact production resources and the translation partition key.",
    });
    this.inspectorTranslationFunction.configureAsyncInvoke({
      retryAttempts: 0,
    });
    const inspectorTranslationSchedule = new events.Rule(
      this,
      "InspectorTranslationSchedule",
      {
        description: "Translate unseen active Inspector descriptions hourly at minute 7",
        schedule: events.Schedule.cron({ minute: "7" }),
        targets: [
          new eventTargets.LambdaFunction(this.inspectorTranslationFunction, {
            retryAttempts: 0,
          }),
        ],
      },
    );
    const webBucket = s3.Bucket.fromBucketName(
      this, "PreviewWebBucket", `shittim-chest-production-records-web-${this.account}`,
    );
    this.ogpFunction = this.httpFunctionWithRole({
      id: "OgpFunction", functionName: OGP_FUNCTION_NAME,
      handler: "shittim_records.ogp_handler.handler", code,
      timeout: Duration.seconds(15), reservedConcurrentExecutions: 4,
      environment: {
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        SESSION_TABLE_NAME: sessionTable.tableName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        WEB_BUCKET_NAME: webBucket.bucketName,
        RECORDS_PUBLIC_HOSTNAME: recordsPublicHostname.valueAsString,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": [
              "PK", "SK", "schema_version", "record_type", "record_id", "question",
              "requester_key", "requester_display_name", "completed_at",
            ] },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["PROFILE#REQUESTER"],
              "dynamodb:Attributes": ["PK", "SK", "schema_version", "record_type", "display_name", "avatar_asset_key", "expiresAt", "updated_at"],
            },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"], resources: [
            `${webBucket.bucketArn}/index.html`, `${mediaBucket.bucketArn}/requesters/*`,
            `${mediaBucket.bucketArn}/ogp/records/*`,
          ],
        }),
        new iam.PolicyStatement({
          actions: ["s3:PutObject"], resources: [`${mediaBucket.bucketArn}/ogp/records/*`],
        }),
      ],
    });
    this.ogpFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) =>
        ["requesters", "ogp/records"].map((prefix) => [
          `AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-media-${nagAccount}/${prefix}/*]`,
          "Public preview reads use only requester avatars and versioned OGP; writes are limited to ogp/records. No memorial, session or secret access.",
        ]),
      )),
    );
    for (const fn of [this.projectorFunction, illustrationWorker]) {
      fn.addEnvironment("OGP_FUNCTION_NAME", `${OGP_FUNCTION_NAME}:live`);
      fn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["lambda:InvokeFunction"],
        resources: [this.formatArn({ service: "lambda", resource: "function", resourceName: `${OGP_FUNCTION_NAME}:live`, arnFormat: ArnFormat.COLON_RESOURCE_NAME })],
      }));
    }
    this.readFunction = this.httpFunctionWithRole({
      id: "ReadFunction",
      functionName: READ_FUNCTION_NAME,
      handler: "shittim_records.read_handler.read_handler",
      code,
      timeout: Duration.seconds(10),
      reservedConcurrentExecutions: 8,
      environment: {
        MOBILE_DEBATE_ENABLED: mobileDebateEnabled.valueAsString,
        RECORDS_DEBATE_FOLLOW_UPS_ENABLED: debateFollowUpsEnabled.valueAsString,
        RECORDS_PUBLIC_HOSTNAME: recordsPublicHostname.valueAsString,
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        SESSION_TABLE_NAME: sessionTable.tableName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:BatchGetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": [GALLERY_TABLE_KEY] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObjectVersion"],
          resources: [GALLERY_ORIGINAL_PREFIX, GALLERY_THUMBNAIL_PREFIX].map((prefix) =>
            `${mediaBucket.bucketArn}/${prefix}/*`,
          ),
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"],
          resources: [...GALLERY_SCHOOL_CATALOG_KEYS, GALLERY_ROSTER_KEY].map((key) =>
            `${mediaBucket.bucketArn}/${key}`,
          ),
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOMOTALK#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:BatchGetItem"],
          resources: [sessionTable.tableArn],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["COST#OPENAI_SUBSCRIPTION"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": [
                "RANKING#WINS",
                "RANKING#REQUESTS",
                "RANKING#AFFECTION",
                "COST#DAILY",
                "FX#DAILY",
              ],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:BatchGetItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["RANKING#AFFECTION#GEN#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [`${archiveTable.tableArn}/index/gsi1`, `${archiveTable.tableArn}/index/gsi2`],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*", "RECORD-FOLLOWUPS#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:BatchGetItem"],
          resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD-FOLLOWUPS#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*", "RECORD-SOURCE#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": ["PK", "SK", "record_id", "schema_version", "record_type"] },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [sessionKeyParameter.parameterArn, oauthConfigParameter.parameterArn],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"],
          resources: [
            `${mediaBucket.bucketArn}/participants/*`,
            `${mediaBucket.bucketArn}/requesters/*`,
            `${mediaBucket.bucketArn}/momotalk/images/*`,
            `${mediaBucket.bucketArn}/debate-images/*`,
          ],
        }),
      ],
    });
    this.readFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) =>
          ["participants", "requesters", "momotalk/images", "debate-images", "winner-illustrations", GALLERY_ORIGINAL_PREFIX, GALLERY_THUMBNAIL_PREFIX].map((prefix) => [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-media-${nagAccount}/${prefix}/*]`,
            "Authenticated reads are restricted to avatars, published images, and immutable debate attachments.",
          ]),
        ),
      ),
    );

    const runtimePromptActiveArn = this.formatArn({
      service: "ssm",
      resource: "parameter",
      resourceName: "shittim-chest/production/runtime-prompts/active",
    });
    const runtimePromptRevisionArn = this.formatArn({
      service: "ssm",
      resource: "parameter",
      resourceName: "shittim-chest/production/runtime-prompts/r??????????????????????????/*",
    });
    this.adminConfigFunction = this.httpFunctionWithRole({
      id: "AdminConfigFunction",
      functionName: ADMIN_CONFIG_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.admin_config_handler",
      code,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 2,
      environment: {
        SESSION_TABLE_NAME: sessionTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        IDENTITY_HMAC_PARAMETER_NAME: identityParameter.parameterName,
        ADMIN_DISCORD_USER_ID_PARAMETER_NAME: adminDiscordIdParameter.parameterName,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
        RUNTIME_PROMPTS_PARAMETER_ROOT: "/shittim-chest/production/runtime-prompts",
        LEGACY_PERSONA_MODERATOR_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/moderator`,
        LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-a`,
        LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-b`,
        LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-c`,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["SESSION#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["ADMIN#PROMPT"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["ADMIN#PROMPT"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [
            identityParameter.parameterArn,
            adminDiscordIdParameter.parameterArn,
            oauthConfigParameter.parameterArn,
            sessionKeyParameter.parameterArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter", "ssm:GetParameters"],
          resources: [runtimePromptActiveArn, runtimePromptRevisionArn],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:PutParameter"],
          resources: [runtimePromptActiveArn],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:PutParameter"],
          resources: [runtimePromptRevisionArn],
          conditions: { StringEquals: { "ssm:Overwrite": "false" } },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:DeleteParameters"],
          resources: [runtimePromptRevisionArn],
        }),
        new iam.PolicyStatement({
          effect: iam.Effect.DENY,
          actions: ["ssm:PutParameter"],
          resources: [runtimePromptRevisionArn],
          conditions: { StringEquals: { "ssm:Overwrite": "true" } },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: ["moderator", "participant-a", "participant-b", "participant-c"].map(
            (participant) =>
              this.formatArn({
                service: "ssm",
                resource: "parameter",
                resourceName: `shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/${participant}`,
              }),
          ),
        }),
      ],
    });
    this.adminConfigFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].map((partition) => [
          `AwsSolutions-IAM5[Resource::${partition}:ssm:${this.region}:${nagAccount}:parameter/shittim-chest/production/runtime-prompts/r??????????????????????????/*]`,
          "Prompt revision access is confined to one fixed-length revision subtree; IAM denies overwrite, retention deletes only inactive revisions, and service validation permits only the exact manifest and five prompt names.",
        ]),
      ),
    );

    this.memorialApiFunction = this.httpFunctionWithRole({
      id: "MemorialApiFunction",
      functionName: MEMORIAL_API_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.memorial_api_handler",
      code,
      memorySize: MEMORIAL_API_MEMORY_MB,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 2,
      environment: {
        SESSION_TABLE_NAME: sessionTable.tableName,
        SOURCE_TABLE_NAME: sourceTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        MEMORIAL_UPLOAD_BUCKET_NAME: memorialUploadBucket.bucketName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        MEMORIAL_GENERATION_QUEUE_URL: memorialGenerationQueue.queueUrl,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["SESSION#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["AFFECTION#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:ConditionCheckItem", "dynamodb:UpdateItem"],
          resources: [sourceTable.tableArn],
          conditions: {
            StringEquals: {
              "dynamodb:EnclosingOperation": "TransactWriteItems",
            },
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["AFFECTION#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:Query"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: [
            "dynamodb:ConditionCheckItem",
            "dynamodb:PutItem",
            "dynamodb:UpdateItem",
          ],
          resources: [statisticsTable.tableArn],
          conditions: {
            StringEquals: {
              "dynamodb:EnclosingOperation": "TransactWriteItems",
            },
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"],
          resources: [`${memorialUploadBucket.bucketArn}/uploads/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"],
          resources: [memorialUploadBucket.bucketArn],
          conditions: {
            StringLike: { "s3:prefix": ["uploads/*"] },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"],
          resources: [`${mediaBucket.bucketArn}/memorials/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"],
          resources: [mediaBucket.bucketArn],
          conditions: {
            StringLike: { "s3:prefix": ["memorials/*"] },
          },
        }),
        new iam.PolicyStatement({
          actions: ["sqs:SendMessage"],
          resources: [memorialGenerationQueue.queueArn],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [oauthConfigParameter.parameterArn, sessionKeyParameter.parameterArn],
        }),
      ],
    });
    this.memorialApiFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) => [
          [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-memorial-upload-${nagAccount}/uploads/*]`,
            "The owner-only memorial API can address only opaque, server-generated object keys in the dedicated ephemeral upload bucket.",
          ],
          [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-media-${nagAccount}/memorials/*]`,
            "The owner-only memorial API reads generated assets only from the private memorial prefix to create short-lived signed responses.",
          ],
        ]),
      ),
    );

    this.memorialWorkerFunction = this.httpFunctionWithRole({
      id: "MemorialWorkerFunction",
      functionName: MEMORIAL_WORKER_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.memorial_worker_handler",
      code,
      timeout: Duration.minutes(5),
      reservedConcurrentExecutions: 1,
      memorySize: 1024,
      environment: {
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        MEMORIAL_UPLOAD_BUCKET_NAME: memorialUploadBucket.bucketName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        MEMORIAL_OPENAI_API_KEY_PARAMETER_NAME: memorialApiKeyParameter.parameterName,
        RUNTIME_PROMPTS_PARAMETER_ROOT: "/shittim-chest/production/runtime-prompts",
        RUNTIME_PROMPTS_ACTIVE_PARAMETER_NAME:
          "/shittim-chest/production/runtime-prompts/active",
        LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-a`,
        LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-b`,
        LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-c`,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"],
          resources: [`${archiveTable.tableArn}/index/gsi3`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:DeleteObject"],
          resources: [`${memorialUploadBucket.bucketArn}/uploads/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"],
          resources: [`${mediaBucket.bucketArn}/participants/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:PutObject"],
          resources: [`${mediaBucket.bucketArn}/memorials/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"],
          resources: [mediaBucket.bucketArn],
          conditions: {
            StringLike: { "s3:prefix": ["memorials/*"] },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter", "ssm:GetParameters"],
          resources: [
            memorialApiKeyParameter.parameterArn,
            runtimePromptActiveArn,
            runtimePromptRevisionArn,
            ...["participant-a", "participant-b", "participant-c"].map((participant) =>
              this.formatArn({
                service: "ssm",
                resource: "parameter",
                resourceName: `shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/${participant}`,
              }),
            ),
          ],
        }),
      ],
    });
    this.memorialWorkerFunction.addEventSource(
      new eventSources.SqsEventSource(memorialGenerationQueue, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );
    this.memorialWorkerFunction.role!.node.addMetadata(
      Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
      Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) => [
          [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-memorial-upload-${nagAccount}/uploads/*]`,
            "The worker can read and permanently delete only opaque keys from the dedicated ephemeral upload bucket.",
          ],
          [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-media-${nagAccount}/participants/*]`,
            "The worker reads only the three current participant presentation assets.",
          ],
          [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::` +
              `shittim-chest-production-records-media-${nagAccount}/memorials/*]`,
            "The worker writes generated memorial assets only below the private memorial prefix.",
          ],
          [
            `AwsSolutions-IAM5[Resource::${partition}:ssm:${this.region}:${nagAccount}:parameter/shittim-chest/production/runtime-prompts/r??????????????????????????/*]`,
            "The active pointer selects one immutable runtime prompt revision and the worker validates and reads only the selected participant prompt.",
          ],
        ]),
      ),
    );

    const momotalkEnvironment = {
      ARCHIVE_TABLE_NAME: archiveTable.tableName,
      STATISTICS_TABLE_NAME: statisticsTable.tableName,
      SESSION_TABLE_NAME: sessionTable.tableName,
      MEDIA_BUCKET_NAME: mediaBucket.bucketName,
      MOMOTALK_QUEUE_URL: momotalkQueue.queueUrl,
      MOMOTALK_OPENAI_API_KEY_PARAMETER_NAME: memorialApiKeyParameter.parameterName,
      LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-a`,
      LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-b`,
      LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME: `/shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/participant-c`,
    };
    const momotalkStatePolicies = () => [
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query"],
        resources: [statisticsTable.tableArn],
        conditions: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOMOTALK#WEEKS", "MOMOTALK#WEEK#*"] },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }),
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:DeleteObjectVersion"],
        resources: [`${mediaBucket.bucketArn}/momotalk/inputs/*`],
      }),
      new iam.PolicyStatement({ actions: ["sqs:SendMessage"], resources: [momotalkQueue.queueArn] }),
    ];
    const momotalkCollector = this.httpFunctionWithRole({
      id: "MomotalkCollectorFunction", functionName: MOMOTALK_COLLECTOR_FUNCTION_NAME,
      handler: "shittim_records.momotalk_handlers.collect_handler", code,
      timeout: Duration.minutes(2), reservedConcurrentExecutions: 1,
      environment: momotalkEnvironment,
      policyStatements: [
        ...momotalkStatePolicies(),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"], resources: [`${archiveTable.tableArn}/index/gsi1`],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["ARCHIVE#COMPLETED"],
              "dynamodb:Attributes": ["PK", "SK", "gsi1pk", "gsi1sk", "record_id", "requester_key", "requester_display_name", "completed_at", "question", "affection"],
            },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"], resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["AFFECTION#PROFILE"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:BatchGetItem"], resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["PROFILE#REQUESTER"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:PutObject"], resources: [`${mediaBucket.bucketArn}/momotalk/inputs/*`],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter", "ssm:GetParameters"],
          resources: [runtimePromptActiveArn, runtimePromptRevisionArn,
            ...["participant-a", "participant-b", "participant-c"].map((participant) => this.formatArn({
              service: "ssm", resource: "parameter",
              resourceName: `shittim-chest/production/personas/${legacyRuntimeConfigVersion.valueAsString}/${participant}`,
            })),
          ],
        }),
      ],
    });
    const runtimeParameterName = `/shittim-chest/production/runtime/${legacyRuntimeConfigVersion.valueAsString}`;
    const announcementParameters = [
      MODERATOR_TOKEN_PARAMETER_NAME,
      runtimeParameterName,
    ].map((name) => this.formatArn({
      service: "ssm", resource: "parameter", resourceName: name.slice(1),
    }));
    // The publisher verifies the current marker itself. It never receives an admin key or amount.
    const spendNotice = this.httpFunctionWithRole({
      id: "SpendNoticeFunction", functionName: SPEND_NOTICE_FUNCTION_NAME,
      handler: "shittim_records.spend_notice.handler", code,
      timeout: Duration.minutes(3), reservedConcurrentExecutions: 1,
      environment: {
        SOURCE_TABLE_NAME: sourceTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        SHITTIM_RUNTIME_CONFIG_PARAMETER: recordLinkNotifications.runtimeConfigParameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [SPEND_CONTROL] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [SPEND_RECEIPTS] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"], resources: announcementParameters,
        }),
      ],
    });
    spendNotice.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.minutes(5) });
    this.costFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["lambda:InvokeFunction"], resources: [spendNotice.functionArn],
    }));
    const rosterAnnouncement = this.httpFunctionWithRole({
      id: "RosterAnnouncementFunction", functionName: ROSTER_ANNOUNCEMENT_FUNCTION_NAME,
      handler: "shittim_records.roster_announcements.handler", code,
      timeout: Duration.minutes(3), reservedConcurrentExecutions: 1,
      environment: {
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        SHITTIM_RUNTIME_CONFIG_PARAMETER: `/shittim-chest/production/runtime/${legacyRuntimeConfigVersion.valueAsString}`,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:GetObjectVersion"],
          resources: [`${mediaBucket.bucketArn}/${GALLERY_ROSTER_KEY}`],
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
          resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["GACHA#ROSTER#ANNOUNCEMENTS"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"], resources: announcementParameters,
        }),
      ],
    });
    // The release role can request verification and delivery without reading the Bot token.
    rosterAnnouncement.addPermission("RosterRelease", {
      action: "lambda:InvokeFunction",
      principal: new iam.ArnPrincipal(this.formatArn({
        service: "iam", region: "", resource: "role",
        resourceName: "ShittimChest-Prod-GitHub-StudentGachaRosterRelease",
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      })),
    });
    const tvNotice = this.httpFunctionWithRole({
      id: "ActivityNoticeFunction", functionName: ACTIVITY_NOTICE_FUNCTION_NAME,
      handler: "shittim_records.activity_announcements.handler", code,
      timeout: Duration.minutes(3), reservedConcurrentExecutions: 1,
      environment: {
        SESSION_TABLE_NAME: sessionTable.tableName,
        RECORDS_PUBLIC_HOSTNAME: "shittim.pitekusu.dev",
        SHITTIM_RUNTIME_CONFIG_PARAMETER: runtimeParameterName,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["TV#ANNOUNCEMENTS"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"], resources: announcementParameters,
        }),
      ],
    });
    // Allow a closing edit to recover after waiting for the exact end time.
    tvNotice.configureAsyncInvoke({ retryAttempts: 2, maxEventAge: Duration.minutes(6) });
    scheduleActivityNotices(this, tvNotice);
    const momotalkAnnouncement = this.httpFunctionWithRole({
      id: "MomotalkAnnouncementFunction", functionName: MOMOTALK_ANNOUNCEMENT_FUNCTION_NAME,
      handler: "shittim_records.momotalk_announcements.handler", code,
      timeout: Duration.minutes(3), reservedConcurrentExecutions: 1,
      environment: {
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        RECORDS_PUBLIC_HOSTNAME: "shittim.pitekusu.dev",
        SHITTIM_RUNTIME_CONFIG_PARAMETER: `/shittim-chest/production/runtime/${legacyRuntimeConfigVersion.valueAsString}`,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOMOTALK#WEEKS", "MOMOTALK#ANNOUNCEMENTS"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"], resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOMOTALK#WEEK#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem", "dynamodb:UpdateItem"], resources: [statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOMOTALK#ANNOUNCEMENTS"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"], resources: announcementParameters,
        }),
      ],
    });
    momotalkAnnouncement.configureAsyncInvoke({
      retryAttempts: 2, maxEventAge: Duration.hours(6),
    });
    const momotalkAnnouncementRule = new events.Rule(this, "MomotalkAnnouncementRule", {
      description: "Announce readable MomoTalk at 20:00 JST Sunday",
      schedule: events.Schedule.cron({ minute: "0", hour: "11", weekDay: "SUN" }),
      targets: [new eventTargets.LambdaFunction(momotalkAnnouncement, {
        retryAttempts: 2, maxEventAge: Duration.hours(6),
      })],
    });
    const momotalkWorker = this.httpFunctionWithRole({
      id: "MomotalkWorkerFunction", functionName: MOMOTALK_WORKER_FUNCTION_NAME,
      handler: "shittim_records.momotalk_handlers.worker_handler", code,
      timeout: Duration.minutes(5), memorySize: 1024, reservedConcurrentExecutions: 2,
      environment: {
        ...momotalkEnvironment,
        MOMOTALK_ANNOUNCEMENT_FUNCTION_NAME: momotalkAnnouncement.functionName,
      },
      policyStatements: [
        ...momotalkStatePolicies(),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"], resources: [memorialApiKeyParameter.parameterArn],
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:PutObject"], resources: [`${mediaBucket.bucketArn}/momotalk/images/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"], resources: [mediaBucket.bucketArn],
          conditions: { StringLike: { "s3:prefix": ["momotalk/images/*"] } },
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject"], resources: [
            `${mediaBucket.bucketArn}/participants/participant-a/memorial-reference.png`,
            `${mediaBucket.bucketArn}/participants/participant-b/memorial-reference.webp`,
            `${mediaBucket.bucketArn}/participants/participant-c/memorial-reference.webp`,
          ],
        }),
      ],
    });
    momotalkWorker.addToRolePolicy(new iam.PolicyStatement({
      actions: ["lambda:InvokeFunction"], resources: [momotalkAnnouncement.functionArn],
    }));
    momotalkWorker.addEventSource(new eventSources.SqsEventSource(momotalkQueue, {
      // SQS maximum concurrency starts at 2; match the worker reservation to avoid throttling.
      batchSize: 1, reportBatchItemFailures: true, maxConcurrency: 2,
    }));
    const momotalkWeeklyRule = new events.Rule(this, "MomotalkWeeklyRule", {
      description: "Collect weekly MomoTalk inputs at 18:00 JST Sunday",
      schedule: events.Schedule.cron({ minute: "0", hour: "9", weekDay: "SUN" }),
      targets: [new eventTargets.LambdaFunction(momotalkCollector, {
        retryAttempts: 2, maxEventAge: Duration.hours(6),
      })],
    });
    const momotalkContinuationRule = new events.Rule(this, "MomotalkContinuationRule", {
      description: "Resume checkpointed MomoTalk after bounded SQS invocation chains",
      schedule: events.Schedule.rate(Duration.minutes(5)),
      targets: [new eventTargets.LambdaFunction(momotalkCollector, {
        event: events.RuleTargetInput.fromObject({
          source: "shittim.momotalk.continuation",
          time: events.EventField.time,
        }),
        retryAttempts: 2, maxEventAge: Duration.minutes(10),
      })],
    });
    for (const fn of [momotalkCollector, momotalkWorker]) {
      fn.role!.node.addMetadata(Validations.ACKNOWLEDGED_RULES_METADATA_KEY, Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) => [
          ...["inputs", "images"].map((prefix) => [
            `AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-media-${nagAccount}/momotalk/${prefix}/*]`,
            "Only weekly MomoTalk inputs and images; no access to private memorials or other media.",
          ]),
          [`AwsSolutions-IAM5[Resource::${partition}:ssm:${this.region}:${nagAccount}:parameter/shittim-chest/production/runtime-prompts/r??????????????????????????/*]`,
            "Read-only validated immutable runtime persona revisions for the weekly snapshot."],
        ]),
      ));
    }

    const webBucketArn = this.formatArn({
      service: "s3",
      region: "",
      account: "",
      resource: `shittim-chest-production-records-web-${this.account}`,
    });
    const statusStackNames = {
      stateful: "ShittimChest-Prod-Stateful",
      release_identity: "ShittimChest-Prod-ReleaseIdentity",
      runtime: "ShittimChest-Prod-Runtime",
      operations: "ShittimChest-Prod-Operations",
      cost_governance: "ShittimChest-Prod-CostGovernance",
      records_stateful: "ShittimChest-Prod-RecordsStateful",
      records_application: "ShittimChest-Prod-RecordsApplication",
      records_edge: "ShittimChest-Prod-RecordsEdge",
    } as const;
    const regionalStatusStackArns = Object.entries(statusStackNames)
      .filter(([label]) => !["cost_governance", "records_edge"].includes(label))
      .map(([, stackName]) =>
        this.formatArn({
          service: "cloudformation",
          resource: "stack",
          resourceName: `${stackName}/*`,
          arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
        }),
      );
    const globalStatusStackArns = [
      statusStackNames.cost_governance,
      statusStackNames.records_edge,
    ].map((stackName) =>
      this.formatArn({
        service: "cloudformation",
        region: "us-east-1",
        resource: "stack",
        resourceName: `${stackName}/*`,
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      }),
    );
    const statusBudgets = {
      project: "shittim-chest-production-project",
      account: "shittim-chest-production-account",
    } as const;
    const statusFunctionNames = {
      records_illustration_worker: ILLUSTRATION_WORKER_NAME,
      records_mobile_debate_api: MOBILE_DEBATE_FUNCTION_NAME,
      records_debate_attachment_cleanup: DEBATE_ATTACHMENT_CLEANUP_FUNCTION_NAME,
      records_mobile_push_worker: MOBILE_PUSH_FUNCTION_NAME,
      records_momotalk_collector: MOMOTALK_COLLECTOR_FUNCTION_NAME,
      records_momotalk_worker: MOMOTALK_WORKER_FUNCTION_NAME,
      records_momotalk_announcement: MOMOTALK_ANNOUNCEMENT_FUNCTION_NAME,
      records_roster_announcement: ROSTER_ANNOUNCEMENT_FUNCTION_NAME,
      records_spend_notice: SPEND_NOTICE_FUNCTION_NAME,
      image_admission: "shittim-chest-production-image-admission",
      discord_status: "shittim-chest-production-discord-status-publisher",
      runtime_reconciler: "shittim-chest-production-runtime-reconciler",
      discord_ingress: "shittim-chest-production-discord-ingress",
      records_projector: "shittim-chest-production-records-projector",
      records_backfill: BACKFILL_FUNCTION_NAME,
      records_auth: AUTH_FUNCTION_NAME,
      records_ranking: RANKING_FUNCTION_NAME,
      records_cost: COST_FUNCTION_NAME,
      records_inspector_translation: INSPECTOR_TRANSLATION_FUNCTION_NAME,
      records_memorial_api: MEMORIAL_API_FUNCTION_NAME,
      records_memorial_worker: MEMORIAL_WORKER_FUNCTION_NAME,
      records_read: READ_FUNCTION_NAME,
      records_ogp: OGP_FUNCTION_NAME,
      records_activity: ACTIVITY_FUNCTION_NAME,
      records_tv_notice: ACTIVITY_NOTICE_FUNCTION_NAME,
      records_admin_config: ADMIN_CONFIG_FUNCTION_NAME,
      records_admin_status: ADMIN_STATUS_FUNCTION_NAME,
    } as const;
    const memorialStatusFunctionNames = [
      ACTIVITY_FUNCTION_NAME,
      ACTIVITY_NOTICE_FUNCTION_NAME,
      ILLUSTRATION_WORKER_NAME,
      DEBATE_ATTACHMENT_CLEANUP_FUNCTION_NAME,
      MOBILE_DEBATE_FUNCTION_NAME,
      MEMORIAL_API_FUNCTION_NAME,
      MEMORIAL_WORKER_FUNCTION_NAME,
      MOMOTALK_COLLECTOR_FUNCTION_NAME,
      MOMOTALK_WORKER_FUNCTION_NAME,
      MOMOTALK_ANNOUNCEMENT_FUNCTION_NAME,
      ROSTER_ANNOUNCEMENT_FUNCTION_NAME,
      SPEND_NOTICE_FUNCTION_NAME,
      MOBILE_PUSH_FUNCTION_NAME,
    ] as const;
    const memorialStatusFunctionArns = memorialStatusFunctionNames.map((functionName) =>
      this.formatArn({
        service: "lambda",
        resource: "function",
        resourceName: functionName,
        arnFormat: ArnFormat.COLON_RESOURCE_NAME,
      }),
    );
    const statusFunctionArns = Object.values(statusFunctionNames)
      .filter(
        (functionName) =>
          !memorialStatusFunctionNames.some(
            (memorialFunctionName) => memorialFunctionName === functionName,
          ),
      )
      .map((functionName) =>
        this.formatArn({
          service: "lambda",
          resource: "function",
          resourceName: functionName,
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
        }),
      );
    const ecsServiceArn = this.formatArn({
      service: "ecs",
      resource: "service",
      resourceName: "shittim-chest-production/shittim-chest-production",
    });
    this.adminStatusFunction = this.httpFunctionWithRole({
      id: "AdminStatusFunction",
      functionName: ADMIN_STATUS_FUNCTION_NAME,
      handler: "shittim_records.lambda_handlers.admin_status_handler",
      code,
      timeout: Duration.seconds(30),
      reservedConcurrentExecutions: 2,
      environment: {
        ADMIN_AWS_ACCOUNT_ID: this.account,
        ADMIN_ALARM_PREFIX: "shittim-chest-production-",
        SOURCE_TABLE_NAME: sourceTable.tableName,
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        STATISTICS_TABLE_NAME: statisticsTable.tableName,
        SESSION_TABLE_NAME: sessionTable.tableName,
        IDENTITY_HMAC_PARAMETER_NAME: identityParameter.parameterName,
        ADMIN_DISCORD_USER_ID_PARAMETER_NAME: adminDiscordIdParameter.parameterName,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        MEMORIAL_UPLOAD_BUCKET_NAME: memorialUploadBucket.bucketName,
        WEB_BUCKET_NAME: `shittim-chest-production-records-web-${this.account}`,
        RELEASE_BUNDLE_BUCKET_NAME: bundleBucket.bucketName,
        RECORDS_PUBLIC_HOSTNAME: recordsPublicHostname.valueAsString,
        PROJECTOR_DLQ_URL: projectorDlq.queueUrl,
        ILLUSTRATION_QUEUE_URL: illustrationQueue.queueUrl,
        MEMORIAL_GENERATION_QUEUE_URL: memorialGenerationQueue.queueUrl,
        MEMORIAL_GENERATION_DLQ_URL: memorialGenerationDlq.queueUrl,
        MOMOTALK_GENERATION_QUEUE_URL: momotalkQueue.queueUrl,
        MOMOTALK_GENERATION_DLQ_URL: momotalkDlq.queueUrl,
        MOBILE_PUSH_QUEUE_URL: mobilePushQueue.queueUrl,
        MOBILE_PUSH_DLQ_URL: mobilePushDlq.queueUrl,
        ECS_CLUSTER_NAME: "shittim-chest-production",
        ECS_SERVICE_NAME: "shittim-chest-production",
        ECS_CONTAINER_NAME: "application",
        ECR_REPOSITORY_NAME: "shittim-chest",
        RUNTIME_STACK_NAME: "ShittimChest-Prod-Runtime",
        RUNTIME_SCHEDULER_NAME: "shittim-chest-production-runtime-reconciler",
        SNS_TOPIC_ARN: this.formatArn({
          service: "sns",
          resource: "shittim-chest-production-operations",
        }),
        SIGNING_PROFILE_NAME: "shittim_chest_ecr",
        COST_ANOMALY_SUBSCRIPTION_NAME: "shittim-chest-production-cost-anomalies",
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["SESSION#*"],
            },
            Null: {
              "dynamodb:LeadingKeys": "false",
            },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": [
                "CONTROL#RUNTIME",
                "CONTROL#DEBATE",
                "CONTROL#OUTBOX",
              ],
            },
            Null: {
              "dynamodb:LeadingKeys": "false",
            },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [
            identityParameter.parameterArn,
            adminDiscordIdParameter.parameterArn,
            oauthConfigParameter.parameterArn,
            sessionKeyParameter.parameterArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: [
            "cloudwatch:DescribeAlarms",
            "cloudwatch:GetMetricData",
            "cloudwatch:GetMetricStatistics",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["ecs:DescribeServices"],
          resources: [ecsServiceArn],
        }),
        new iam.PolicyStatement({
          actions: ["ecs:DescribeTaskDefinition"],
          resources: ["*"],
          conditions: {
            StringEquals: { "aws:RequestedRegion": this.region },
          },
        }),
        new iam.PolicyStatement({
          actions: ["cloudformation:DescribeStacks", "cloudformation:ListStackResources"],
          resources: [...regionalStatusStackArns, ...globalStatusStackArns],
        }),
        new iam.PolicyStatement({
          actions: ["ecr:DescribeImages"],
          resources: [repositoryArn],
        }),
        new iam.PolicyStatement({
          actions: ["ecr:DescribeRepositories"],
          resources: [repositoryArn],
        }),
        new iam.PolicyStatement({
          actions: [
            "inspector2:ListCoverage",
            "inspector2:ListFindingAggregations",
            "inspector2:ListFindings",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: [
            "s3:GetEncryptionConfiguration",
            "s3:GetBucketPublicAccessBlock",
            "s3:GetBucketVersioning",
            "s3:GetLifecycleConfiguration",
          ],
          resources: [
            mediaBucket.bucketArn,
            memorialUploadBucket.bucketArn,
            webBucketArn,
            bundleBucket.bucketArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: [
            "dynamodb:DescribeContinuousBackups",
            "dynamodb:DescribeTable",
            "dynamodb:DescribeTimeToLive",
          ],
          resources: [
            sourceTable.tableArn,
            archiveTable.tableArn,
            statisticsTable.tableArn,
            sessionTable.tableArn,
          ],
        }),
        new iam.PolicyStatement({
          actions: ["lambda:GetFunctionConcurrency", "lambda:GetFunctionConfiguration"],
          resources: statusFunctionArns,
        }),
        new iam.PolicyStatement({
          actions: ["cloudfront:ListDistributions"],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["cloudfront:GetDistribution", "cloudfront:ListInvalidations"],
          resources: [
            this.formatArn({
              service: "cloudfront",
              region: "",
              resource: "distribution",
              resourceName: "*",
            }),
          ],
        }),
        new iam.PolicyStatement({
          actions: ["acm:DescribeCertificate"],
          resources: [
            this.formatArn({
              service: "acm",
              region: "us-east-1",
              resource: "certificate",
              resourceName: "*",
            }),
          ],
        }),
        new iam.PolicyStatement({
          actions: ["sqs:GetQueueAttributes"],
          resources: [projectorDlq.queueArn],
        }),
        new iam.PolicyStatement({
          actions: ["apigateway:GET"],
          resources: [
            this.formatArn({
              service: "apigateway",
              account: "",
              resource: "/apis",
              resourceName: "*",
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          ],
        }),
        new iam.PolicyStatement({
          actions: ["scheduler:GetSchedule"],
          resources: [
            this.formatArn({
              service: "scheduler",
              resource: "schedule",
              resourceName: "default/shittim-chest-production-runtime-reconciler",
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          ],
        }),
        new iam.PolicyStatement({
          actions: ["sns:GetTopicAttributes"],
          resources: [
            this.formatArn({
              service: "sns",
              resource: "shittim-chest-production-operations",
            }),
          ],
        }),
        new iam.PolicyStatement({
          actions: ["ssm:DescribeParameters"],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["budgets:ViewBudget"],
          resources: Object.values(statusBudgets).map((budgetName) =>
            this.formatArn({
              service: "budgets",
              region: "",
              resource: "budget",
              resourceName: budgetName,
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          ),
        }),
        new iam.PolicyStatement({
          actions: ["ce:GetAnomalySubscriptions"],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          actions: ["signer:GetSigningProfile"],
          resources: [
            this.formatArn({
              service: "signer",
              resource: "",
              resourceName: "signing-profiles/shittim_chest_ecr",
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          ],
        }),
      ],
    });
    // The Admin Status role's existing inline policies are close to the IAM size limit.
    const studentGachaStatusPolicy = new iam.ManagedPolicy(this, "AdminStatusStudentGachaReadPolicy", {
      roles: [this.adminStatusFunction.role!],
      statements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["CONTROL#GACHA"],
              "dynamodb:Attributes": ["PK", "SK", "record_type", "count"],
            },
            StringEquals: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"],
          resources: [mediaBucket.bucketArn],
          conditions: {
            StringEquals: {
              "s3:prefix": [
                "student-gacha/roster/blue_archive_characters_with_npcs.json",
                "student-gacha/assets/show.gif",
                ...GALLERY_SCHOOL_CATALOG_KEYS,
                "participants/participant-a/memorial-reference.png",
                "participants/participant-b/memorial-reference.webp",
                "participants/participant-c/memorial-reference.webp",
              ],
            },
            NumericLessThanEquals: { "s3:max-keys": 1 },
          },
        }),
      ],
    });
    this.adminStatusFunction.node.addDependency(studentGachaStatusPolicy);
    this.adminStatusFunction.role!.attachInlinePolicy(
      new iam.Policy(this, "AdminStatusStatisticsReadPolicy", {
        statements: [
          new iam.PolicyStatement({
            actions: ["dynamodb:GetItem"],
            resources: [statisticsTable.tableArn],
            conditions: {
              "ForAllValues:StringEquals": {
                "dynamodb:LeadingKeys": [
                  "AFFECTION#SEED",
                  "COLLECTOR#COST",
                  "RANKING#AFFECTION",
                ],
              },
              Null: {
                "dynamodb:LeadingKeys": "false",
              },
            },
          }),
        ],
      }),
    );
    this.adminStatusFunction.role!.attachInlinePolicy(
      new iam.Policy(this, "AdminStatusInspectorTranslationReadPolicy", {
        statements: [
          new iam.PolicyStatement({
            actions: ["dynamodb:BatchGetItem"],
            resources: [statisticsTable.tableArn],
            conditions: {
              "ForAllValues:StringEquals": {
                "dynamodb:LeadingKeys": ["ADMIN#INSPECTOR_TRANSLATION"],
              },
              Null: {
                "dynamodb:LeadingKeys": "false",
              },
            },
          }),
        ],
      }),
    );
    this.adminStatusFunction.role!.attachInlinePolicy(
      new iam.Policy(this, "AdminStatusEventBridgeReadPolicy", {
        statements: [
          new iam.PolicyStatement({
            actions: ["events:DescribeRule"],
            resources: [
              this.formatArn({
                service: "events",
                resource: "rule",
                resourceName: "shittim-chest-production-abnormal-task-stopped",
                arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
              }),
            ],
          }),
        ],
      }),
    );
    this.adminStatusFunction.role!.attachInlinePolicy(
      new iam.Policy(this, "AdminStatusMemorialReadPolicy", {
        statements: [
          new iam.PolicyStatement({
            actions: [
              "lambda:GetFunctionConcurrency",
              "lambda:GetFunctionConfiguration",
            ],
            resources: memorialStatusFunctionArns,
          }),
          new iam.PolicyStatement({
            actions: ["sqs:GetQueueAttributes"],
            resources: [
              memorialGenerationQueue.queueArn, memorialGenerationDlq.queueArn,
              momotalkQueue.queueArn, momotalkDlq.queueArn, mobilePushQueue.queueArn,
              mobilePushDlq.queueArn, illustrationQueue.queueArn, illustrationDlq.queueArn,
            ],
          }),
        ],
      }),
    );
    for (const [function_, reason] of [
      [
        this.adminStatusFunction,
        "CloudWatch, Inspector, SSM metadata, Cost Explorer, CloudFront discovery, and ECS DescribeTaskDefinition APIs do not support complete resource-level scoping. DescribeTaskDefinition is restricted to the production region, and the handler validates the exact service task definition, container name, repository, and digest before resolving its ECR tags. API Gateway is restricted to HTTP API resources in the production region, EventBridge to exact rule ARNs, and CloudFormation to eight exact production stack names whose immutable ARN suffixes cannot be predicted. CloudFront and ACM resources are resolved from the exact allowlisted public hostname. All remaining reads use exact production resources.",
      ],
    ] as const) {
      Validations.of(function_.role!).acknowledge({
        id: "AwsSolutions-IAM5[Resource::*]",
        reason,
      });
      const nagAccount = Token.isUnresolved(this.account) ? "<AWS::AccountId>" : this.account;
      function_.role!.node.addMetadata(
        Validations.ACKNOWLEDGED_RULES_METADATA_KEY,
        Object.fromEntries(
          ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) => [
            [
              `AwsSolutions-IAM5[Resource::${partition}:acm:us-east-1:` +
                `${nagAccount}:certificate/*]`,
              reason,
            ],
            ...Object.entries(statusStackNames).map(([label, stackName]) => [
              `AwsSolutions-IAM5[Resource::${partition}:cloudformation:` +
                `${["cost_governance", "records_edge"].includes(label) ? "us-east-1" : this.region}:` +
                `${nagAccount}:stack/${stackName}/*]`,
              reason,
            ]),
            [
              `AwsSolutions-IAM5[Resource::${partition}:cloudfront::` +
                `${nagAccount}:distribution/*]`,
              reason,
            ],
            [
              `AwsSolutions-IAM5[Resource::${partition}:apigateway:${this.region}::/apis/*]`,
              reason,
            ],
          ]),
        ),
      );
    }

    // The player cannot read Records sessions, TV notice receipts or the Records archive.
    const programFiles = activityMediaKeys();
    const activity = this.httpFunctionWithRole({
      id: "ActivityFunction", functionName: ACTIVITY_FUNCTION_NAME,
      handler: "shittim_records.activity_handler.handler", code,
      timeout: Duration.seconds(12), reservedConcurrentExecutions: 8, memorySize: 1024,
      environment: {
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        SESSION_TABLE_NAME: sessionTable.tableName,
        OAUTH_CONFIG_PARAMETER_NAME: oauthConfigParameter.parameterName,
        RUNTIME_CONFIG_PARAMETER_NAME: runtimeParameterName,
        MODERATOR_TOKEN_PARAMETER_NAME,
      },
      policyStatements: [
        ...(programFiles.length ? [new iam.PolicyStatement({
          actions: ["s3:GetObject"],
          resources: programFiles.map(key => mediaBucket.arnForObjects(key)),
        })] : []),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"],
          resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["ACTIVITY#*"] },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [
            oauthConfigParameter.parameterArn,
            this.formatArn({ service: "ssm", resource: "parameter", resourceName: runtimeParameterName.slice(1) }),
            this.formatArn({ service: "ssm", resource: "parameter",
              resourceName: MODERATOR_TOKEN_PARAMETER_NAME.slice(1) }),
          ],
        }),
      ],
    });
    const activityAlias = new lambda.Alias(this, "ActivityLiveAlias", {
      aliasName: "live",
      version: new lambda.Version(this, "ActivityVersion", {
        lambda: activity, codeSha256: bundleCodeSha256.valueAsString,
        // Advance live with the allowed-channel configuration even on a code-identical release.
        description: `Activity runtime=${legacyRuntimeConfigVersion.valueAsString}`,
      }),
    });
    const ogpVersion = new lambda.Version(this, "OgpVersion", {
      lambda: this.ogpFunction, codeSha256: bundleCodeSha256.valueAsString,
    });
    const ogpAlias = new lambda.Alias(this, "OgpLiveAlias", {
      aliasName: "live", version: ogpVersion,
    });
    const authVersion = new lambda.Version(this, "AuthVersion", {
      lambda: this.authFunction,
      codeSha256: bundleCodeSha256.valueAsString,
    });
    const readVersion = new lambda.Version(this, "ReadVersion", {
      lambda: this.readFunction,
      codeSha256: bundleCodeSha256.valueAsString,
      description: `Read follow-ups enabled=${debateFollowUpsEnabled.valueAsString} mobile=${mobileDebateEnabled.valueAsString}`,
    });
    const adminConfigVersion = new lambda.Version(this, "AdminConfigVersion", {
      lambda: this.adminConfigFunction,
      codeSha256: bundleCodeSha256.valueAsString,
    });
    const adminStatusVersion = new lambda.Version(this, "AdminStatusVersion", {
      lambda: this.adminStatusFunction,
      codeSha256: bundleCodeSha256.valueAsString,
    });
    const memorialApiVersion = new lambda.Version(this, "MemorialApiVersion", {
      lambda: this.memorialApiFunction,
      codeSha256: bundleCodeSha256.valueAsString,
      // Publish memory-only changes to live even when the bundle hash stays the same.
      description: `Memorial API memory=${MEMORIAL_API_MEMORY_MB} MB`,
    });
    const authAlias = new lambda.Alias(this, "AuthLiveAlias", {
      aliasName: "live",
      version: authVersion,
    });
    const readAlias = new lambda.Alias(this, "ReadLiveAlias", {
      aliasName: "live",
      version: readVersion,
    });
    const adminConfigAlias = new lambda.Alias(this, "AdminConfigLiveAlias", {
      aliasName: "live",
      version: adminConfigVersion,
    });
    const adminStatusAlias = new lambda.Alias(this, "AdminStatusLiveAlias", {
      aliasName: "live",
      version: adminStatusVersion,
    });
    const memorialApiAlias = new lambda.Alias(this, "MemorialApiLiveAlias", {
      aliasName: "live",
      version: memorialApiVersion,
    });

    const ingressPartitions = [
      "CONTROL#INGRESS", "CONTROL#INGRESS#ACTIVE", "INGRESS_OPERATION#m_*",
      "INGRESS_SEMANTIC_OPERATION#m_*", "MOBILE_INGRESS#*",
    ];
    const sourceMetaFields = [
      "PK", "SK", "schema_version", "record_type", "debate_id", "requester_id",
      "guild_id", "channel_id", "current_phase", "current_attempt_id", "thread_id",
      "control_panel_message_id", "updated_at",
    ];
    this.mobileDebateFunction = this.httpFunctionWithRole({
      id: "MobileDebateFunction", functionName: MOBILE_DEBATE_FUNCTION_NAME,
      handler: "shittim_records.mobile_debate_handler.handler", code,
      timeout: Duration.seconds(29), reservedConcurrentExecutions: 2, memorySize: 1024,
      environment: {
        SOURCE_TABLE_NAME: sourceTable.tableName, SESSION_TABLE_NAME: sessionTable.tableName,
        ARCHIVE_TABLE_NAME: archiveTable.tableName,
        IDENTITY_HMAC_PARAMETER_NAME: identityParameter.parameterName,
        SESSION_KEY_PARAMETER_NAME: sessionKeyParameter.parameterName,
        RUNTIME_CONFIG_PARAMETER_NAME: runtimeParameterName,
        MODERATOR_TOKEN_PARAMETER_NAME,
        PUBLIC_ORIGIN: `https://${recordsPublicHostname.valueAsString}`,
        MOBILE_DEBATE_ENABLED: mobileDebateEnabled.valueAsString,
        RECORDS_DEBATE_FOLLOW_UPS_ENABLED: debateFollowUpsEnabled.valueAsString,
        MOBILE_DEBATE_CHANNEL_ID: mobileDebateChannel.valueAsString,
      },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:Query"], resources: [sourceTable.tableArn],
          conditions: { "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ingressPartitions }, Null: { "dynamodb:LeadingKeys": "false" } },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem", "dynamodb:UpdateItem"], resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ingressPartitions },
            StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:ConditionCheckItem"], resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["CONTROL#DEPLOYMENT", SPEND_CONTROL] },
            StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["DEBATE#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": sourceMetaFields },
            StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
            Null: { "dynamodb:Attributes": "false", "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:DeleteItem"], resources: [sessionTable.tableArn],
          conditions: { "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] }, Null: { "dynamodb:LeadingKeys": "false" } },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:ConditionCheckItem"], resources: [sessionTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
            StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": ["PK", "SK", "schema_version", "record_type", "record_id", "requester_key", "question"] },
            StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
            Null: { "dynamodb:Attributes": "false", "dynamodb:LeadingKeys": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"], resources: [archiveTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD-SOURCE#*"] },
            "ForAllValues:StringEquals": { "dynamodb:Attributes": ["PK", "SK", "record_id", "debate_id", "attempt_id"] },
            StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
            Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
          },
        }),
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"], resources: [
            identityParameter.parameterArn, sessionKeyParameter.parameterArn,
            this.formatArn({ service: "ssm", resource: "parameter", resourceName: runtimeParameterName.slice(1) }),
            this.formatArn({ service: "ssm", resource: "parameter", resourceName: MODERATOR_TOKEN_PARAMETER_NAME.slice(1) }),
          ],
        }),
      ],
    });
    this.readFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:GetObjectVersion"], resources: [
        mediaBucket.arnForObjects("debate-images/*"), mediaBucket.arnForObjects("winner-illustrations/*"),
      ],
    }));
    this.mobileDebateFunction.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    this.mobileDebateFunction.addEnvironment("MEMORIAL_UPLOAD_BUCKET_NAME", memorialUploadBucket.bucketName);
    this.mobileDebateFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem"],
      resources: [sourceTable.tableArn],
      conditions: { "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["DEBATE_UPLOAD#*", "DEBATE_UPLOAD_ID#*"] }, Null: { "dynamodb:LeadingKeys": "false" } },
    }));
    this.mobileDebateFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject", "s3:PutObject"], resources: [`${memorialUploadBucket.bucketArn}/debate-uploads/*`],
    }));
    this.mobileDebateFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:ListBucket"],
      resources: [memorialUploadBucket.bucketArn],
      // GetObject can return 403 for a missing upload. Confirm only the reserved key.
      conditions: {
        StringLike: { "s3:prefix": `debate-uploads/${"?".repeat(43)}.bin` },
        NumericEquals: { "s3:max-keys": 1 },
      },
    }));
    this.mobileDebateFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"], resources: [`${mediaBucket.bucketArn}/debate-images/*`],
    }));
    const attachmentCleanup = this.httpFunctionWithRole({
      id: "DebateAttachmentCleanupFunction", functionName: DEBATE_ATTACHMENT_CLEANUP_FUNCTION_NAME,
      handler: "shittim_records.mobile_debate_handler.cleanup_handler", code,
      timeout: Duration.minutes(2), reservedConcurrentExecutions: 1,
      environment: { SOURCE_TABLE_NAME: sourceTable.tableName, MEDIA_BUCKET_NAME: mediaBucket.bucketName },
      policyStatements: [
        new iam.PolicyStatement({
          actions: ["dynamodb:Query"], resources: [`${sourceTable.tableArn}/index/gsi1`],
          conditions: { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["ATTACHMENT#EXPIRY"] }, Null: { "dynamodb:LeadingKeys": "false" } },
        }),
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"], resources: [sourceTable.tableArn],
          conditions: { "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["DEBATE_UPLOAD#*", "DEBATE_UPLOAD_ID#*"] }, Null: { "dynamodb:LeadingKeys": "false" } },
        }),
        new iam.PolicyStatement({
          actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:DeleteObjectVersion"], resources: [`${mediaBucket.bucketArn}/debate-images/*`],
        }),
        new iam.PolicyStatement({
          actions: ["s3:ListBucket"], resources: [mediaBucket.bucketArn],
          conditions: { StringLike: { "s3:prefix": ["debate-images/*"] } },
        }),
      ],
    });
    const attachmentCleanupSchedule = new events.Rule(this, "DebateAttachmentCleanupSchedule", {
      description: "Clean up expired debate attachments daily at 12:47 JST",
      schedule: events.Schedule.cron({ minute: "47", hour: "3" }),
      targets: [new eventTargets.LambdaFunction(attachmentCleanup)],
    });
    // Keep Operations in the existing policy. Records rule ARNs exceed the remaining inline budget.
    const eventBridgeStatusPolicy = new iam.ManagedPolicy(this, "AdminStatusRecordsRulesReadPolicy", {
      roles: [this.adminStatusFunction.role!],
      statements: [
        new iam.PolicyStatement({
          actions: ["events:DescribeRule"],
          resources: [
            rankingSchedule.ruleArn,
            awsFxCostSchedule.ruleArn,
            openAiCostSchedule.ruleArn,
            openAiSpendSchedule.ruleArn,
            inspectorTranslationSchedule.ruleArn,
            momotalkWeeklyRule.ruleArn,
            momotalkContinuationRule.ruleArn,
            momotalkAnnouncementRule.ruleArn,
            mobilePushSweepRule.ruleArn,
            attachmentCleanupSchedule.ruleArn,
          ],
        }),
      ],
    });
    this.adminStatusFunction.node.addDependency(eventBridgeStatusPolicy);
    for (const function_ of [this.mobileDebateFunction, attachmentCleanup]) {
      function_.role!.node.addMetadata(Validations.ACKNOWLEDGED_RULES_METADATA_KEY, Object.fromEntries(
        ["arn:aws", "arn:<AWS::Partition>"].flatMap((partition) => [
          [`AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-media-${nagAccount}/debate-images/*]`,
            "Only immutable original and vision objects bound to owned debate image reservations are accessible."],
          ...(function_ === this.mobileDebateFunction ? [[
            `AwsSolutions-IAM5[Resource::${partition}:s3:::shittim-chest-production-records-memorial-upload-${nagAccount}/debate-uploads/*]`,
            "Presigned POST and validation address only temporary debate image uploads; memorial uploads are excluded.",
          ]] : []),
        ]),
      ));
    }
    const mobileDebateVersion = new lambda.Version(this, "MobileDebateVersion", {
      lambda: this.mobileDebateFunction, codeSha256: bundleCodeSha256.valueAsString,
      // Lambda versions freeze configuration. Flag changes must replace the
      // version and advance live even when the reviewed code bundle is unchanged.
      description: `Native debate admission enabled=${mobileDebateEnabled.valueAsString} follow-ups=${debateFollowUpsEnabled.valueAsString}`,
    });
    const mobileDebateAlias = new lambda.Alias(this, "MobileDebateLiveAlias", {
      aliasName: "live", version: mobileDebateVersion,
    });

    const accessLogs = new logs.LogGroup(this, "RecordsApiAccessLogs", {
      logGroupName: "/aws/apigateway/shittim-chest-production-records",
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const accessLogDestinationArn = this.formatArn({
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
      resource: "log-group",
      resourceName: accessLogs.logGroupName,
      service: "logs",
    });
    const api = new apigatewayv2.HttpApi(this, "RecordsApi", {
      apiName: "shittim-chest-production-records",
      createDefaultStage: false,
      disableExecuteApiEndpoint: false,
    });
    Validations.of(api).acknowledge({
      id: "AwsSolutions-APIG4",
      reason:
        "OAuth bootstrap routes are public by design; protected routes validate the server-side hashed Session record inside the two isolated Lambda handlers.",
    });
    const activityIntegration = new integrations.HttpLambdaIntegration(
      "ActivityIntegration", activityAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    // Records releases forbid route removal. Old clients get 410 on /token without
    // exchanging their code. All authentication now happens in /join.
    const activityRoutes = ["token", "join", "state", "control", "leave", "media"].flatMap((operation) =>
      api.addRoutes({
        path: `/activity/api/${operation}`, methods: [apigatewayv2.HttpMethod.POST],
        integration: activityIntegration,
      }),
    );
    const ogpIntegration = new integrations.HttpLambdaIntegration("OgpIntegration", ogpAlias, {
      payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0,
    });
    for (const path of ["/records/{recordId}", "/og/records/{recordId}/{version}"]) {
      api.addRoutes({ path, methods: [apigatewayv2.HttpMethod.GET, apigatewayv2.HttpMethod.HEAD], integration: ogpIntegration });
    }
    const authIntegration = new integrations.HttpLambdaIntegration(
      "AuthIntegration",
      authAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    const mobileDebateIntegration = new integrations.HttpLambdaIntegration(
      "MobileDebateIntegration", mobileDebateAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    api.addRoutes({ path: "/api/v1/debate-requests", methods: [apigatewayv2.HttpMethod.GET, apigatewayv2.HttpMethod.POST], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-requests/{requestId}", methods: [apigatewayv2.HttpMethod.GET], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-requests/{requestId}/cancel", methods: [apigatewayv2.HttpMethod.POST], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-requests/{requestId}/retry", methods: [apigatewayv2.HttpMethod.POST], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-requests/{requestId}/operations/{operationId}", methods: [apigatewayv2.HttpMethod.GET], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-attachments/uploads", methods: [apigatewayv2.HttpMethod.POST], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-attachments/uploads/{attachmentId}", methods: [apigatewayv2.HttpMethod.GET], integration: mobileDebateIntegration });
    api.addRoutes({ path: "/api/v1/debate-attachments/uploads/{attachmentId}/complete", methods: [apigatewayv2.HttpMethod.POST], integration: mobileDebateIntegration });
    const readIntegration = new integrations.HttpLambdaIntegration(
      "ReadIntegration",
      readAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    const adminConfigIntegration = new integrations.HttpLambdaIntegration(
      "AdminConfigIntegration",
      adminConfigAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    const adminStatusIntegration = new integrations.HttpLambdaIntegration(
      "AdminStatusIntegration",
      adminStatusAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    const memorialApiIntegration = new integrations.HttpLambdaIntegration(
      "MemorialApiIntegration",
      memorialApiAlias,
      { payloadFormatVersion: apigatewayv2.PayloadFormatVersion.VERSION_2_0 },
    );
    for (const path of [
      "/api/v1/auth/discord/start",
      "/api/v1/auth/discord/callback",
      "/api/v1/session",
      "/api/v1/auth/mobile/authorize",
      "/api/v1/auth/mobile/session",
    ]) {
      api.addRoutes({ path, methods: [apigatewayv2.HttpMethod.GET], integration: authIntegration });
    }
    api.addRoutes({
      path: "/api/v1/logout",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: authIntegration,
    });
    for (const path of [
      "/api/v1/auth/mobile/start",
      "/api/v1/auth/mobile/exchange",
      "/api/v1/auth/mobile/logout",
    ]) {
      api.addRoutes({ path, methods: [apigatewayv2.HttpMethod.POST], integration: authIntegration });
    }
    api.addRoutes({
      path: "/api/v1/auth/mobile/notifications/device",
      methods: [apigatewayv2.HttpMethod.PUT, apigatewayv2.HttpMethod.DELETE],
      integration: authIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records/search",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records/requesters",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records/sync-index",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records/{recordId}",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/records/{recordId}/follow-ups",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    for (const path of [
      "/api/v1/gallery",
      "/api/v1/gallery/roster",
      "/api/v1/gallery/school-logos",
      "/api/v1/gallery/thumbnails",
      "/api/v1/gallery/{cardId}",
      "/api/v1/gallery/{cardId}/original",
    ]) {
      api.addRoutes({ path, methods: [apigatewayv2.HttpMethod.GET], integration: readIntegration });
    }
    api.addRoutes({
      path: "/api/v1/insights/rankings",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/insights/affection-rankings",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    api.addRoutes({
      path: "/api/v1/insights/costs",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: readIntegration,
    });
    for (const path of [
      "/api/v1/admin/prompts",
      "/api/v1/admin/prompts/revisions",
      "/api/v1/admin/prompts/revisions/{revision}",
    ]) {
      api.addRoutes({
        path,
        methods: [apigatewayv2.HttpMethod.GET],
        integration: adminConfigIntegration,
      });
    }
    for (const path of [
      "/api/v1/momotalk/weeks",
      "/api/v1/momotalk/weeks/{weekId}/rooms",
      "/api/v1/momotalk/weeks/{weekId}/rooms/{roomId}",
    ]) {
      api.addRoutes({ path, methods: [apigatewayv2.HttpMethod.GET], integration: readIntegration });
    }
    for (const path of [
      "/api/v1/admin/prompts/apply",
      "/api/v1/admin/prompts/rollback",
    ]) {
      api.addRoutes({
        path,
        methods: [apigatewayv2.HttpMethod.POST],
        integration: adminConfigIntegration,
      });
    }
    api.addRoutes({
      path: "/api/v1/admin/status",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: adminStatusIntegration,
    });
    api.addRoutes({
      path: "/api/v1/admin/status/refresh",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: adminStatusIntegration,
    });
    api.addRoutes({
      path: "/api/v1/memorial",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: memorialApiIntegration,
    });
    api.addRoutes({
      path: "/api/v1/memorial/upload",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: memorialApiIntegration,
    });
    api.addRoutes({
      path: "/api/v1/memorial/generate",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: memorialApiIntegration,
    });
    api.addRoutes({
      path: "/api/v1/memorial/memories/{cycle}",
      methods: [apigatewayv2.HttpMethod.GET],
      integration: memorialApiIntegration,
    });
    api.addRoutes({
      path: "/api/v1/memorial/reset",
      methods: [apigatewayv2.HttpMethod.POST],
      integration: memorialApiIntegration,
    });
    const stage = api.addStage("DefaultStage", {
      stageName: "$default",
      autoDeploy: true,
      throttle: { rateLimit: 10, burstLimit: 20 },
      accessLogSettings: {
        destination: {
          bind: () => ({ destinationArn: accessLogDestinationArn }),
        },
        format: apigateway.AccessLogFormat.custom(
          JSON.stringify({
            requestId: "$context.requestId",
            routeKey: "$context.routeKey",
            status: "$context.status",
            latency: "$context.responseLatency",
            responseSize: "$context.responseLength",
          }),
        ),
      },
    });
    // The L2 stage exposes default throttles only. Leave every Records route unchanged.
    (stage.node.defaultChild as apigatewayv2.CfnStage).routeSettings = {
      "POST /activity/api/state": { ThrottlingRateLimit: 120, ThrottlingBurstLimit: 60 },
      "POST /activity/api/media": { ThrottlingRateLimit: 24, ThrottlingBurstLimit: 24 },
      "POST /activity/api/token": { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
      "POST /activity/api/join": { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
      "POST /activity/api/control": { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 5 },
    };
    stage.node.addDependency(accessLogs, ...activityRoutes);
    new CfnOutput(this, "RecordsApiEndpoint", { value: stage.url });
  }

  private httpFunctionWithRole(options: {
    readonly id: string;
    readonly functionName: string;
    readonly handler: string;
    readonly code: lambda.Code;
    readonly timeout: Duration;
    readonly reservedConcurrentExecutions: number;
    readonly memorySize?: number;
    readonly environment: Readonly<Record<string, string>>;
    readonly policyStatements: readonly iam.PolicyStatement[];
  }): lambda.Function {
    const logGroup = new logs.LogGroup(this, `${options.id}Logs`, {
      logGroupName: `/aws/lambda/${options.functionName}`,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const role = new iam.Role(this, `${options.id}Role`, {
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
      description: `Least-privilege execution role for ${options.functionName}`,
    });
    logGroup.grantWrite(role);
    for (const statement of options.policyStatements) {
      role.addToPrincipalPolicy(statement);
    }
    return new lambda.Function(this, options.id, {
      functionName: options.functionName,
      architecture: lambda.Architecture.ARM_64,
      runtime: lambda.Runtime.PYTHON_3_15,
      handler: options.handler,
      code: options.code,
      memorySize: options.memorySize ?? 512,
      timeout: options.timeout,
      reservedConcurrentExecutions: options.reservedConcurrentExecutions,
      role,
      logGroup,
      environment: options.environment,
      loggingFormat: lambda.LoggingFormat.JSON,
    });
  }

  private functionWithRole(options: {
    readonly id: string;
    readonly functionName: string;
    readonly handler: string;
    readonly code: lambda.Code;
    readonly timeout: Duration;
    readonly reservedConcurrentExecutions?: number;
    readonly memorySize?: number;
    readonly sourceTable: dynamodb.ITable;
    readonly onlyDebatePartitions?: boolean;
    readonly archiveTable: dynamodb.ITable;
    readonly statisticsTable: dynamodb.ITable;
    readonly identityParameter: ssm.IStringParameter;
    readonly presentationParameter: ssm.IStringParameter;
    readonly allowScan: boolean;
    readonly allowAffectionProjection: boolean;
    readonly recordLinkNotifications?: {
      readonly publicHostname: string;
      readonly runtimeConfigParameterName: string;
      readonly moderatorTokenParameterName: string;
    };
  }): lambda.Function {
    const logGroup = new logs.LogGroup(this, `${options.id}Logs`, {
      logGroupName: `/aws/lambda/${options.functionName}`,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const role = new iam.Role(this, `${options.id}Role`, {
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
      description: `Least-privilege execution role for ${options.functionName}`,
    });
    logGroup.grantWrite(role);
    const debateKeyCondition = (patterns: string[]) => options.onlyDebatePartitions ? {
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": patterns },
      Null: { "dynamodb:LeadingKeys": "false" },
    } : {};
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: options.allowScan ? ["dynamodb:Query", "dynamodb:Scan"] : ["dynamodb:Query"],
        resources: [options.sourceTable.tableArn],
        conditions: debateKeyCondition(["DEBATE#*"]),
      }),
    );
    if (options.allowAffectionProjection) {
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [options.sourceTable.tableArn],
          conditions: {
            "ForAllValues:StringLike": {
              "dynamodb:LeadingKeys": ["AFFECTION#REQUESTER#*"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      );
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
          resources: [options.statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["AFFECTION#PROFILE"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      );
    }
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem"],
        resources: [options.archiveTable.tableArn],
        conditions: debateKeyCondition(["RECORD#*"]),
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:PutItem"],
        resources: [options.archiveTable.tableArn],
        conditions: {
          ...debateKeyCondition(["RECORD#*", "RECORD-SOURCE#*", "RECORD-FOLLOWUPS#*"]),
          StringEquals: {
            "dynamodb:EnclosingOperation": "TransactWriteItems",
          },
        },
      }),
    );
    if (options.allowScan) {
      role.addToPrincipalPolicy(new iam.PolicyStatement({
        actions: ["dynamodb:PutItem"],
        resources: [options.archiveTable.tableArn],
        conditions: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD-SOURCE#*"] },
          Null: { "dynamodb:LeadingKeys": "false" },
        },
      }));
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
          resources: [options.statisticsTable.tableArn],
        }),
      );
    }
    if (options.recordLinkNotifications !== undefined) {
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
          resources: [options.statisticsTable.tableArn],
          conditions: {
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["RECORD_LINK_NOTIFICATION"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      );
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:PutItem"],
          resources: [options.statisticsTable.tableArn],
          conditions: {
            StringEquals: {
              "dynamodb:EnclosingOperation": "TransactWriteItems",
            },
            "ForAllValues:StringEquals": {
              "dynamodb:LeadingKeys": ["RECORD_LINK_NOTIFICATION"],
            },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      );
      role.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [
            this.formatArn({
              service: "ssm",
              resource: "parameter",
              resourceName: options.recordLinkNotifications.runtimeConfigParameterName.slice(1),
            }),
            this.formatArn({
              service: "ssm",
              resource: "parameter",
              resourceName: options.recordLinkNotifications.moderatorTokenParameterName.slice(1),
            }),
          ],
        }),
      );
    }
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameters"],
        resources: [
          options.identityParameter.parameterArn,
          options.presentationParameter.parameterArn,
        ],
      }),
    );
    return new lambda.Function(this, options.id, {
      functionName: options.functionName,
      architecture: lambda.Architecture.ARM_64,
      runtime: lambda.Runtime.PYTHON_3_15,
      handler: options.handler,
      code: options.code,
      memorySize: options.memorySize ?? 512,
      timeout: options.timeout,
      reservedConcurrentExecutions: options.reservedConcurrentExecutions,
      role,
      logGroup,
      environment: {
        SOURCE_TABLE_NAME: options.sourceTable.tableName,
        ARCHIVE_TABLE_NAME: options.archiveTable.tableName,
        STATISTICS_TABLE_NAME: options.statisticsTable.tableName,
        IDENTITY_HMAC_PARAMETER_NAME: options.identityParameter.parameterName,
        PRESENTATION_PARAMETER_NAME: options.presentationParameter.parameterName,
        ...(options.recordLinkNotifications === undefined
          ? {}
          : {
              RECORDS_PUBLIC_HOSTNAME: options.recordLinkNotifications.publicHostname,
              SHITTIM_RUNTIME_CONFIG_PARAMETER:
                options.recordLinkNotifications.runtimeConfigParameterName,
              SHITTIM_MODERATOR_TOKEN_PARAMETER:
                options.recordLinkNotifications.moderatorTokenParameterName,
            }),
      },
      loggingFormat: lambda.LoggingFormat.JSON,
    });
  }
}
