import { App, Tags, Validations } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { AwsSolutionsChecks } from "cdk-nag";
import { beforeAll, describe, expect, test } from "vitest";

import { RecordsApplicationStack } from "../lib/records-application-stack";
import { RecordsStatefulStack } from "../lib/records-stateful-stack";
import { activityMediaKeys, noticeSchedule } from "../lib/activity-schedule";

const recordsFunctionNames = [
  "projector",
  "activity",
  "tv-notice",
  "illustration-worker",
  "backfill",
  "auth",
  "ranking",
  "cost",
  "inspector-translation",
  "read",
  "ogp",
  "admin-config",
  "admin-status",
  "memorial-api",
  "memorial-worker",
  "momotalk-collector",
  "momotalk-worker",
  "momotalk-announcement",
  "roster-announcement",
  "spend-notice",
  "mobile-push-worker",
  "mobile-debate-api",
  "debate-attachment-cleanup",
].map((name) => `shittim-chest-production-records-${name}`);

type PolicyStatement = {
  readonly Action: string | string[];
  readonly Condition?: Record<string, unknown>;
  readonly Effect?: string;
  readonly Resource: unknown;
};

function actionsOf(statement: PolicyStatement): string[] {
  return Array.isArray(statement.Action) ? statement.Action : [statement.Action];
}

function synthesize(): {
  readonly checks: AwsSolutionsChecks;
  readonly stack: RecordsApplicationStack;
  readonly template: Template;
} {
  const app = new App();
  const env = { account: "000000000000", region: "ap-northeast-1" };
  const stateful = new RecordsStatefulStack(app, "RecordsStateful", {
    env,
    stackName: "ShittimChest-Prod-RecordsStateful",
    terminationProtection: true,
  });
  const stack = new RecordsApplicationStack(app, "RecordsApplication", {
    env,
    stackName: "ShittimChest-Prod-RecordsApplication",
    terminationProtection: true,
  });
  for (const target of [stateful, stack]) {
    Tags.of(target).add("Project", "shittim-chest");
    Tags.of(target).add("Environment", "production");
    Tags.of(target).add("ManagedBy", "cdk");
  }
  const checks = new AwsSolutionsChecks(app, { verbose: true });
  Validations.of(app).addPlugins(checks);
  app.synth();
  return { checks, stack, template: Template.fromStack(stack) };
}

describe("RecordsApplicationStack", () => {
  let fixture: ReturnType<typeof synthesize>;
  beforeAll(() => {
    fixture = synthesize();
  });

  test("isolates native debate admission and exposes only bounded progress metadata", () => {
    const { template } = fixture;
    template.hasParameter("MobileDebateEnabled", { Default: "false", AllowedValues: ["false", "true"] });
    template.hasParameter("DebateFollowUpsEnabled", { Default: "false", AllowedValues: ["false", "true"] });
    template.hasParameter("MobileDebateChannelId", { Default: "", NoEcho: true });
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-mobile-debate-api",
      Handler: "shittim_records.mobile_debate_handler.handler",
      Architectures: ["arm64"], Timeout: 29, ReservedConcurrentExecutions: 2,
      Environment: { Variables: {
        MOBILE_DEBATE_ENABLED: { Ref: "MobileDebateEnabled" },
        RECORDS_DEBATE_FOLLOW_UPS_ENABLED: { Ref: "DebateFollowUpsEnabled" },
        MOBILE_DEBATE_CHANNEL_ID: { Ref: "MobileDebateChannelId" },
        SOURCE_TABLE_NAME: { Ref: "SourceDebateTableName" },
        SESSION_TABLE_NAME: "shittim-chest-production-records-sessions",
        ARCHIVE_TABLE_NAME: "shittim-chest-production-records",
      } },
    });
    template.hasResourceProperties("AWS::Lambda::Version", {
      FunctionName: { Ref: Match.stringLikeRegexp("^MobileDebateFunction") },
      Description: { "Fn::Join": ["", [
        "Native debate admission enabled=", { Ref: "MobileDebateEnabled" },
        " follow-ups=", { Ref: "DebateFollowUpsEnabled" },
      ]] },
    });
    template.hasResourceProperties("AWS::Lambda::Version", {
      FunctionName: { Ref: Match.stringLikeRegexp("^ReadFunction") },
      Description: { "Fn::Join": ["", [
        "Read follow-ups enabled=", { Ref: "DebateFollowUpsEnabled" },
        " mobile=", { Ref: "MobileDebateEnabled" },
      ]] },
    });
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const native = routes.filter(route => route.Properties.RouteKey.includes("/debate-requests"));
    expect(native.map(route => route.Properties.RouteKey).sort()).toEqual([
      "GET /api/v1/debate-requests",
      "GET /api/v1/debate-requests/{requestId}",
      "GET /api/v1/debate-requests/{requestId}/operations/{operationId}",
      "POST /api/v1/debate-requests",
      "POST /api/v1/debate-requests/{requestId}/cancel",
      "POST /api/v1/debate-requests/{requestId}/retry",
    ]);
    expect(new Set(native.map(route => JSON.stringify(route.Properties.Target))).size).toBe(1);
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const own = policies.filter(policy => JSON.stringify(policy.Properties.Roles).includes("MobileDebateFunctionRole"));
    const statements = own.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const database = statements.filter(statement => actionsOf(statement).some(action => action.startsWith("dynamodb:")));
    expect(database).toHaveLength(9);
    for (const statement of database.filter(statement => actionsOf(statement).some(action =>
      ["dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"].includes(action)))) {
      if (JSON.stringify(statement.Condition).includes("DEBATE_UPLOAD#")) {
        expect(statement.Condition).toEqual({
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["DEBATE_UPLOAD#*", "DEBATE_UPLOAD_ID#*"] },
          Null: { "dynamodb:LeadingKeys": "false" },
        });
      } else {
        expect(statement.Condition?.StringEquals).toEqual({ "dynamodb:EnclosingOperation": "TransactWriteItems" });
      }
      expect(JSON.stringify(statement.Condition)).not.toContain("DEBATE#");
      expect(JSON.stringify(statement.Condition)).not.toContain("RECORD#");
    }
    const progress = database.filter(statement => JSON.stringify(statement.Condition).includes("dynamodb:Attributes"));
    expect(progress).toHaveLength(3);
    for (const statement of progress) {
      expect(statement.Action).toBe("dynamodb:GetItem");
      expect(statement.Condition?.Null).toEqual({ "dynamodb:Attributes": "false", "dynamodb:LeadingKeys": "false" });
      expect(statement.Condition?.StringEqualsIfExists).toEqual({ "dynamodb:Select": "SPECIFIC_ATTRIBUTES" });
      expect(JSON.stringify(statement.Condition)).not.toMatch(/responses|votes|persona|body/);
    }
    const sourceProgress = progress.find(statement =>
      JSON.stringify(statement.Condition).includes("DEBATE#*"));
    expect(sourceProgress?.Condition?.["ForAllValues:StringEquals"]).toEqual({
      "dynamodb:Attributes": [
        "PK", "SK", "schema_version", "record_type", "debate_id", "requester_id",
        "guild_id", "channel_id", "current_phase", "current_attempt_id", "thread_id",
        "control_panel_message_id", "updated_at",
      ],
    });
    const followUpSource = progress.find(statement =>
      JSON.stringify(statement.Condition).includes("RECORD-SOURCE#*"));
    expect(followUpSource?.Condition?.["ForAllValues:StringEquals"]).toEqual({
      "dynamodb:Attributes": ["PK", "SK", "record_id", "debate_id", "attempt_id"],
    });
    const revocation = database.filter(statement => actionsOf(statement).includes("dynamodb:DeleteItem"));
    expect(revocation).toHaveLength(1);
    expect(revocation[0]?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    expect(statements.filter(statement => actionsOf(statement).some(action => action.startsWith("ssm:")))).toEqual([
      expect.objectContaining({ Action: "ssm:GetParameters", Resource: expect.any(Array) }),
    ]);
    const serialized = JSON.stringify(own);
    for (const forbidden of ["dynamodb:Scan", "ecs:", "sqs:", "ssm:Put", "openai", "AFFECTION#", "runtime-prompts"]) {
      expect(serialized).not.toContain(forbidden);
    }
    const readers = policies.filter(policy => JSON.stringify(policy.Properties.Roles).includes("ReadFunctionRole"));
    const readerActions = readers.flatMap(policy => policy.Properties.PolicyDocument.Statement).flatMap(actionsOf);
    expect(readerActions).not.toContain("dynamodb:PutItem");
    expect(readerActions).not.toContain("dynamodb:UpdateItem");
  });

  test("allows mobile control bindings while retaining transaction and partition boundaries", () => {
    const policies = Object.values(fixture.template.findResources("AWS::IAM::Policy"));
    const mobilePolicies = policies.filter(policy =>
      JSON.stringify(policy.Properties.Roles).includes("MobileDebateFunctionRole"));
    const statements = mobilePolicies.flatMap(policy =>
      policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const ingress = statements.filter(statement =>
      JSON.stringify(statement.Condition?.["ForAllValues:StringLike"] ?? {}).includes("CONTROL#INGRESS"));
    expect(ingress).toHaveLength(2);
    for (const statement of ingress) {
      expect(statement.Condition?.["ForAllValues:StringLike"]).toEqual({
        "dynamodb:LeadingKeys": [
          "CONTROL#INGRESS", "CONTROL#INGRESS#ACTIVE", "INGRESS_OPERATION#m_*",
          "INGRESS_SEMANTIC_OPERATION#m_*", "MOBILE_INGRESS#*",
        ],
      });
      expect(statement.Condition?.Null).toEqual({ "dynamodb:LeadingKeys": "false" });
      expect(JSON.stringify(statement.Resource)).toContain("SourceDebateTableName");
    }
    const reads = ingress.find(statement => actionsOf(statement).includes("dynamodb:GetItem"));
    expect(reads?.Action).toEqual(["dynamodb:GetItem", "dynamodb:Query"]);
    const writes = ingress.find(statement => actionsOf(statement).includes("dynamodb:PutItem"));
    expect(writes?.Action).toEqual(["dynamodb:PutItem", "dynamodb:UpdateItem"]);
    expect(writes?.Condition?.StringEquals).toEqual({
      "dynamodb:EnclosingOperation": "TransactWriteItems",
    });
  });

  test("keeps debate image uploads, reads and cleanup private and isolated", () => {
    const { template } = fixture;
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const images = routes.filter(route => route.Properties.RouteKey.includes("/debate-attachments/"));
    expect(images.map(route => route.Properties.RouteKey).sort()).toEqual([
      "GET /api/v1/debate-attachments/uploads/{attachmentId}",
      "POST /api/v1/debate-attachments/uploads",
      "POST /api/v1/debate-attachments/uploads/{attachmentId}/complete",
    ]);
    expect(new Set(images.map(route => JSON.stringify(route.Properties.Target))).size).toBe(1);
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-debate-attachment-cleanup",
      Handler: "shittim_records.mobile_debate_handler.cleanup_handler",
      ReservedConcurrentExecutions: 1, Timeout: 120,
    });
    template.hasResourceProperties("AWS::Events::Rule", { ScheduleExpression: "cron(47 3 * * ? *)" });
    const policies = Object.entries(template.findResources("AWS::IAM::Policy"));
    const cleanup = policies.filter(([id]) => id.startsWith("DebateAttachmentCleanupFunctionRole"));
    const cleanupText = JSON.stringify(cleanup);
    expect(cleanupText).toContain("s3:DeleteObjectVersion");
    expect(cleanupText).toContain("ATTACHMENT#EXPIRY");
    expect(cleanupText).toContain("debate-images/*");
    expect(cleanupText).not.toContain("s3:DeleteObject\"");
    expect(cleanupText).not.toContain("s3:PutObject");
    expect(cleanupText).not.toContain("ssm:");
    const native = policies.filter(([id]) => id.startsWith("MobileDebateFunctionRole"));
    const nativeText = JSON.stringify(native);
    expect(nativeText).toContain("debate-uploads/*");
    expect(nativeText).toContain("debate-images/*");
    expect(nativeText).not.toContain("/memorials/");
    const read = policies.filter(([id]) => id.startsWith("ReadFunctionRole"));
    expect(JSON.stringify(read)).toContain("s3:GetObjectVersion");
    for (const prefix of ["OgpFunctionRole", "MomotalkWorkerFunctionRole", "MemorialWorkerFunctionRole"]) {
      expect(JSON.stringify(policies.filter(([id]) => id.startsWith(prefix)))).not.toContain("debate-images/");
    }
    template.resourceCountIs("AWS::S3::Bucket", 0);
  });

  test("isolates S3 existence checks for staged debate uploads and expired debate images", () => {
    const policies = Object.entries(fixture.template.findResources("AWS::IAM::Policy"));
    const cleanup = policies.filter(([id]) => id.startsWith("DebateAttachmentCleanupFunctionRole"));
    const cleanupStatements = cleanup.flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    expect(cleanupStatements.filter(statement => actionsOf(statement).includes("s3:ListBucket"))).toEqual([
      {
        Action: "s3:ListBucket",
        Condition: { StringLike: { "s3:prefix": ["debate-images/*"] } },
        Effect: "Allow",
        Resource: { "Fn::Join": ["", [
          "arn:", { Ref: "AWS::Partition" }, ":s3:::shittim-chest-production-records-media-000000000000",
        ]] },
      },
    ]);
    const native = policies.filter(([id]) => id.startsWith("MobileDebateFunctionRole"));
    const nativeStatements = native.flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    expect(nativeStatements.filter(statement => actionsOf(statement).includes("s3:ListBucket"))).toEqual([
      {
        Action: "s3:ListBucket",
        Condition: {
          StringLike: { "s3:prefix": `debate-uploads/${"?".repeat(43)}.bin` },
          NumericEquals: { "s3:max-keys": 1 },
        },
        Effect: "Allow",
        Resource: { "Fn::Join": ["", [
          "arn:", { Ref: "AWS::Partition" }, ":s3:::shittim-chest-production-records-memorial-upload-000000000000",
        ]] },
      },
    ]);
    for (const [id, policy] of policies) {
      if (id.startsWith("DebateAttachmentCleanupFunctionRole") || id.startsWith("MobileDebateFunctionRole")) continue;
      const listStatements = (policy.Properties.PolicyDocument.Statement as PolicyStatement[])
        .filter(statement => actionsOf(statement).includes("s3:ListBucket"));
      expect(JSON.stringify(listStatements)).not.toContain("debate-images");
      expect(JSON.stringify(listStatements)).not.toContain("debate-uploads");
      if (id.startsWith("ReadFunctionRole")) {
        expect(listStatements).toEqual([]);
      }
    }
  });

  test("isolates mobile notification sending behind a serialized FIFO queue and bounded sweep", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-mobile-push-worker",
      Handler: "shittim_records.mobile_notification_handlers.handler",
      Architectures: ["arm64"],
      Timeout: 120,
      MemorySize: 1024,
      ReservedConcurrentExecutions: 1,
      Environment: { Variables: {
        MOBILE_PUSH_QUEUE_URL: Match.anyValue(),
        FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME: "/shittim-chest/production/records/firebase/service-account",
        STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
        SESSION_TABLE_NAME: "shittim-chest-production-records-sessions",
        ARCHIVE_TABLE_NAME: "shittim-chest-production-records",
      } },
    });
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      FunctionName: { Ref: Match.stringLikeRegexp("^MobilePushFunction") },
      BatchSize: 1,
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      ScalingConfig: Match.absent(),
      EventSourceArn: Match.objectLike({ "Fn::Join": Match.arrayWith([
        Match.arrayWith([Match.stringLikeRegexp("mobile-push\\.fifo$")]),
      ]) }),
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      Description: "Recover pending Android record notifications every minute",
      ScheduleExpression: "rate(1 minute)",
      Targets: [Match.objectLike({
        Arn: { "Fn::GetAtt": [Match.stringLikeRegexp("^MobilePushFunction"), "Arn"] },
        RetryPolicy: { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60 },
      })],
    });
    template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
      FunctionName: { Ref: Match.stringLikeRegexp("^MobilePushFunction") },
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 60,
      Qualifier: "$LATEST",
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const sender = policies.filter(policy => JSON.stringify(policy).includes("MobilePushFunctionRole"));
    const statements = sender.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const database = statements.filter(statement => actionsOf(statement).some(action => action.startsWith("dynamodb:")));
    expect(database).toHaveLength(4);
    expect(database.find(statement => actionsOf(statement).includes("dynamodb:Query"))?.Condition).toEqual({
      "ForAllValues:StringLike": {
        "dynamodb:LeadingKeys": ["MOBILE_PUSH_DEVICE", "MOBILE_PUSH_OUTBOX", "MOBILE_PUSH_DELIVERY#*"],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    expect(database.find(statement => actionsOf(statement).includes("dynamodb:PutItem"))?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_DELIVERY#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const archive = database.find(statement => JSON.stringify(statement.Condition).includes("dynamodb:Attributes"));
    expect(archive?.Action).toBe("dynamodb:GetItem");
    expect(archive?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["RECORD#*"] },
      "ForAllValues:StringEquals": { "dynamodb:Attributes": [
        "PK", "SK", "record_id", "record_type", "requester_display_name",
      ] },
      Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
    });
    const session = database.find(statement => JSON.stringify(statement.Resource).includes("records-sessions"));
    expect(session?.Action).toBe("dynamodb:GetItem");
    expect(session?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const secret = statements.filter(statement => actionsOf(statement).some(action => action.startsWith("ssm:")));
    expect(secret).toHaveLength(1);
    expect(secret[0]?.Action).toBe("ssm:GetParameter");
    expect(JSON.stringify(secret[0]?.Resource)).toContain("parameter/shittim-chest/production/records/firebase/service-account");
    const text = JSON.stringify(sender);
    for (const forbidden of ["dynamodb:Scan", "s3:", "AFFECTION#", "MEMORIAL#", "PROFILE#", "discord", "openai", "runtime-prompts"]) {
      expect(text).not.toContain(forbidden);
    }
    const projector = policies.filter(policy => JSON.stringify(policy).includes("ProjectorFunctionRole"));
    const projectorStatements = projector.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const outbox = projectorStatements.find(statement => JSON.stringify(statement.Condition ?? {}).includes("MOBILE_PUSH_OUTBOX"));
    expect(outbox?.Action).toBe("dynamodb:PutItem");
    expect(outbox?.Condition).toEqual({
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_OUTBOX"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const projectorText = JSON.stringify(projector);
    expect(projectorText).toContain("sqs:SendMessage");
    for (const forbidden of ["MOBILE_PUSH_DEVICE", "MOBILE_PUSH_DELIVERY", "MOBILE_SESSION#", "firebase/"]) {
      expect(projectorText).not.toContain(forbidden);
    }
    const backfillText = JSON.stringify(policies.filter(policy => JSON.stringify(policy).includes("BackfillFunctionRole")));
    expect(backfillText).not.toContain("MOBILE_PUSH");
    expect(backfillText).not.toContain("sqs:SendMessage");
  });

  test("adds only native device registration routes and grants Auth access to device bindings", () => {
    const { template } = fixture;
    const authStatements = Object.values(template.findResources("AWS::IAM::Policy"))
      .filter(policy => JSON.stringify(policy).includes("AuthFunctionRole"))
      .flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const stats = authStatements.filter(statement => JSON.stringify(statement.Resource).includes("records-statistics"));
    expect(stats).toHaveLength(1);
    expect(actionsOf(stats[0]!)).toEqual(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"]);
    expect(stats[0]?.Condition).toEqual({
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOBILE_PUSH_DEVICE"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const conditionCheck = authStatements.find(statement => actionsOf(statement).includes("dynamodb:ConditionCheckItem"));
    expect(conditionCheck?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOBILE_SESSION#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const session = routes.find(route => route.Properties.RouteKey === "GET /api/v1/auth/mobile/session");
    expect(session).toBeDefined();
    for (const method of ["PUT", "DELETE"]) {
      const device = routes.find(route => route.Properties.RouteKey === `${method} /api/v1/auth/mobile/notifications/device`);
      expect(device).toBeDefined();
      expect(device?.Properties.Target).toEqual(session?.Properties.Target);
    }
    expect(JSON.stringify(authStatements)).not.toContain("firebase/");
  });

  test("isolates winner illustration generation from readers and historical backfill", () => {
    const { template } = fixture;
    const policies = Object.entries(template.findResources("AWS::IAM::Policy"));
    const policyText = (role: string) =>
      JSON.stringify(policies.filter(([id]) => id.startsWith(role)));
    const worker = policyText("IllustrationWorkerFunctionRole");
    expect(worker).toContain("WINNER_ILLUSTRATION");
    expect(worker).toContain("winner-illustrations/*");
    expect(worker).toContain("DEBATE#*");
    expect(worker).toContain("memorial-api-key");
    expect(worker).toContain("sqs:ReceiveMessage");
    expect(worker).not.toContain("dynamodb:Scan");
    expect(worker).not.toContain("s3:DeleteObject");
    expect(worker).not.toContain("runtime-prompts");
    expect(policyText("ReadFunctionRole")).toContain("winner-illustrations/*");
    for (const role of ["ProjectorFunctionRole", "BackfillFunctionRole", "ReadFunctionRole"]) {
      expect(policyText(role)).not.toContain("memorial-api-key");
    }
    expect(policyText("BackfillFunctionRole")).not.toContain("sqs:SendMessage");
  });

  test("isolates weekly MomoTalk generation and grants no affection or memorial access", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-momotalk-worker",
      Timeout: 300, MemorySize: 1024, ReservedConcurrentExecutions: 2,
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 9 ? * SUN *)",
      Description: "Collect weekly MomoTalk inputs at 18:00 JST Sunday",
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "rate(5 minutes)",
      Description: "Resume checkpointed MomoTalk after bounded SQS invocation chains",
      Targets: Match.arrayWith([Match.objectLike({
        InputTransformer: {
          InputPathsMap: { time: "$.time" },
          InputTemplate: '{"source":"shittim.momotalk.continuation","time":<time>}',
        },
        RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 600 },
      })]),
    });
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1, FunctionResponseTypes: ["ReportBatchItemFailures"],
      ScalingConfig: { MaximumConcurrency: 2 },
      EventSourceArn: Match.objectLike({ "Fn::Join": Match.arrayWith([Match.arrayWith([Match.stringLikeRegexp("momotalk-generation$")])]) }),
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const worker = policies.filter(policy => JSON.stringify(policy).includes("MomotalkWorkerFunctionRole"));
    const statements = worker.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const database = statements.filter(s => actionsOf(s).some(a => a.startsWith("dynamodb:")));
    expect(database).toHaveLength(1);
    expect(database[0]?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MOMOTALK#WEEKS", "MOMOTALK#WEEK#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const text = JSON.stringify(worker);
    expect(text).toContain("/momotalk/inputs/*");
    expect(text).toContain("/momotalk/images/*");
    expect(text).not.toContain("/memorials/");
    expect(text).not.toContain("AFFECTION#");
    expect(text).not.toContain("discord");
    const read = JSON.stringify(policies.filter(policy => JSON.stringify(policy).includes("ReadFunctionRole")));
    expect(read).toContain("/momotalk/images/*");
    expect(read).not.toContain("/momotalk/inputs/");
    const collector = policies.filter(policy => JSON.stringify(policy).includes("MomotalkCollectorFunctionRole"));
    const archive = collector.flatMap(policy => policy.Properties.PolicyDocument.Statement)
      .find(statement => statement.Condition?.["ForAllValues:StringEquals"]?.["dynamodb:Attributes"]);
    expect(archive.Condition["ForAllValues:StringEquals"]["dynamodb:Attributes"])
      .toEqual(expect.arrayContaining(["PK", "SK", "gsi1pk", "gsi1sk"]));
    for (const route of ["/api/v1/momotalk/weeks", "/api/v1/momotalk/weeks/{weekId}/rooms", "/api/v1/momotalk/weeks/{weekId}/rooms/{roomId}"]) {
      template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: `GET ${route}` });
    }
  });

  test("announces published MomoTalk at 20 JST with isolated Discord and receipt permissions", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-momotalk-announcement",
      Handler: "shittim_records.momotalk_announcements.handler",
      Timeout: 180, MemorySize: 512, ReservedConcurrentExecutions: 1,
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 11 ? * SUN *)",
      Description: "Announce readable MomoTalk at 20:00 JST Sunday",
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const notifier = policies.filter(policy => JSON.stringify(policy).includes("MomotalkAnnouncementFunctionRole"));
    const statements = notifier.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const writes = statements.filter(statement => actionsOf(statement).includes("dynamodb:PutItem"));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.Condition).toEqual({
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["MOMOTALK#ANNOUNCEMENTS"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const text = JSON.stringify(notifier);
    expect(text).toContain("production/discord/moderator/token");
    expect(text).toContain("production/runtime/");
    for (const forbidden of ["s3:", "AFFECTION#", "PROFILE#", "runtime-prompts", "production/personas", "openai"]) {
      expect(text).not.toContain(forbidden);
    }
    const worker = policies.filter(policy => JSON.stringify(policy).includes("MomotalkWorkerFunctionRole"));
    const invocations = worker.flatMap(policy => policy.Properties.PolicyDocument.Statement)
      .filter((statement: PolicyStatement) => actionsOf(statement).includes("lambda:InvokeFunction"));
    expect(invocations).toHaveLength(1);
    expect(JSON.stringify(invocations[0].Resource)).toContain("MomotalkAnnouncementFunction");
    expect(JSON.stringify(invocations[0].Resource)).not.toContain("*");
  });

  test("lets only the roster publisher request a verified Discord announcement", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-roster-announcement",
      Handler: "shittim_records.roster_announcements.handler",
      Timeout: 180, ReservedConcurrentExecutions: 1,
    });
    const grants = Object.values(template.findResources("AWS::Lambda::Permission"))
      .filter(grant => JSON.stringify(grant.Properties.FunctionName).includes("RosterAnnouncementFunction"));
    expect(grants).toHaveLength(1);
    expect(grants[0]?.Properties).toMatchObject({
      Action: "lambda:InvokeFunction",
      Principal: { "Fn::Join": ["", [
        "arn:", { Ref: "AWS::Partition" },
        ":iam::000000000000:role/ShittimChest-Prod-GitHub-StudentGachaRosterRelease",
      ]] },
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"))
      .filter(policy => JSON.stringify(policy.Properties.Roles).includes("RosterAnnouncementFunctionRole"));
    const statements = policies.flatMap(policy => policy.Properties.PolicyDocument.Statement) as PolicyStatement[];
    const storage = statements.filter(s => actionsOf(s).some(a => a.startsWith("s3:")));
    expect(storage).toHaveLength(1);
    expect(storage[0]?.Action).toEqual(["s3:GetObject", "s3:GetObjectVersion"]);
    expect(JSON.stringify(storage[0]?.Resource)).toContain("/student-gacha/roster/blue_archive_characters_with_npcs.json");
    expect(JSON.stringify(storage[0]?.Resource)).not.toContain("*");
    const database = statements.filter(s => actionsOf(s).some(a => a.startsWith("dynamodb:")));
    expect(database).toHaveLength(1);
    expect(database[0]?.Condition).toEqual({
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["GACHA#ROSTER#ANNOUNCEMENTS"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const parameters = statements.filter(s => actionsOf(s).some(a => a.startsWith("ssm:")));
    expect(parameters).toHaveLength(1);
    expect(parameters[0]?.Action).toBe("ssm:GetParameter");
    expect(parameters[0]?.Resource).toHaveLength(2);
    expect(JSON.stringify(parameters)).toContain("production/discord/moderator/token");
    expect(JSON.stringify(parameters)).toContain("production/runtime/");
  });

  test("synthesizes when the deployment account is unresolved", () => {
    const app = new App();
    const stack = new RecordsApplicationStack(app, "RecordsApplication", {
      env: { region: "ap-northeast-1" },
      stackName: "ShittimChest-Prod-RecordsApplication",
      terminationProtection: true,
    });
    const checks = new AwsSolutionsChecks(app, { verbose: true });
    Validations.of(app).addPlugins(checks);

    expect(() => app.synth()).not.toThrow();
    expect(checks.validateScope(stack).success).toBe(true);
  });

  test("creates Records ARM64 functions from one immutable S3 version", () => {
    const { stack, template } = fixture;

    expect(stack.terminationProtection).toBe(true);
    template.resourceCountIs("AWS::Lambda::Function", recordsFunctionNames.length);
    for (const functionName of recordsFunctionNames) {
      template.hasResourceProperties("AWS::Lambda::Function", {
        Architectures: ["arm64"],
        Code: {
          S3Bucket: { Ref: "RecordsBundleBucketName" },
          S3Key: { Ref: "RecordsBundleObjectKey" },
          S3ObjectVersion: { Ref: "RecordsBundleObjectVersion" },
        },
        FunctionName: functionName,
        MemorySize: functionName.endsWith("-memorial-api")
          ? 1769
          : functionName.endsWith("-worker") || functionName.endsWith("-mobile-debate-api") || functionName.endsWith("-activity")
            ? 1024
            : 512,
        Runtime: "python3.15",
      });
    }
  });

  test("keeps fixed ADMIN inventory out of the Lambda environment", () => {
    const { template } = fixture;
    const adminStatusFunction = Object.values(
      template.findResources("AWS::Lambda::Function"),
    ).find(
      (resource) =>
        resource.Properties.FunctionName ===
        "shittim-chest-production-records-admin-status",
    );
    const variables = adminStatusFunction?.Properties.Environment?.Variables;

    expect(variables).toBeDefined();
    for (const name of [
      "ADMIN_STATUS_FUNCTIONS_JSON",
      "ADMIN_STACKS_JSON",
      "ADMIN_STATUS_PARAMETERS_JSON",
      "ADMIN_BUDGETS_JSON",
    ]) {
      expect(variables).not.toHaveProperty(name);
    }
    expect(Buffer.byteLength(JSON.stringify(variables), "utf8")).toBeLessThan(3000);
  });

  test("binds each function to one explicit 90-day log group", () => {
    const { template } = fixture;
    const logGroups = template.findResources("AWS::Logs::LogGroup");

    template.resourceCountIs("AWS::Logs::LogGroup", recordsFunctionNames.length + 1);
    for (const functionName of recordsFunctionNames) {
      const [logGroupLogicalId] = Object.entries(logGroups).find(
        ([, resource]) =>
          resource.Properties.LogGroupName === `/aws/lambda/${functionName}` &&
          resource.Properties.RetentionInDays === 90,
      ) ?? [undefined];
      const functionResource = Object.values(
        template.findResources("AWS::Lambda::Function"),
      ).find((resource) => resource.Properties.FunctionName === functionName);

      expect(logGroupLogicalId).toBeDefined();
      expect(functionResource?.Properties.LoggingConfig).toEqual({
        LogFormat: "JSON",
        LogGroup: { Ref: logGroupLogicalId },
      });
    }
    for (const resource of Object.values(logGroups)) {
      expect(resource.Properties.RetentionInDays).toBe(90);
    }
  });

  test("prepares the notice and closing edit one minute early in UTC, even across a date boundary", () => {
    const episode = { episodeId: "test", version: 1, durationMs: 246_000 };
    const slot = { episodeId: "test", version: 1, scheduledAt: "2027-01-01T09:02:00+09:00" };
    expect(noticeSchedule({ episodes: [episode], schedule: [] }).state).toBe("DISABLED");
    expect(noticeSchedule({ episodes: [episode], schedule: [slot] })).toEqual({
      state: "ENABLED", scheduleExpression: "cron(5,58 0,23 1,31 1,12 ? *)",
    });
    expect(() => noticeSchedule({ episodes: [], schedule: [slot] })).toThrow();
    expect(noticeSchedule({
      episodes: [{ ...episode, durationMs: 238_000 }], schedule: [{ ...slot, leadInMs: 4_000 }],
    }).scheduleExpression).toBe("cron(5,58 0,23 1,31 1,12 ? *)");
    expect(() => noticeSchedule({
      episodes: [{ ...episode, durationMs: 1_200_000 }], schedule: [{ ...slot, leadInMs: 4_000 }],
    })).toThrow();
  });

  test("isolates scheduled TV notices from the viewing API and its sessions", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Scheduler::Schedule", {
      FlexibleTimeWindow: { Mode: "OFF" }, ScheduleExpressionTimezone: "UTC",
      Target: {
        Input: JSON.stringify({ source: "aws.scheduler", time: "<aws.scheduler.scheduled-time>" }),
        RetryPolicy: { MaximumEventAgeInSeconds: 120, MaximumRetryAttempts: 2 },
      },
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "shittim_records.activity_announcements.handler",
      Timeout: 180, ReservedConcurrentExecutions: 1,
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter(
      resource => JSON.stringify(resource.Properties.Roles).includes("ActivityNoticeFunctionRole"),
    );
    expect(policies).toHaveLength(1);
    const statements = policies[0]!.Properties.PolicyDocument.Statement as PolicyStatement[];
    expect(statements.flatMap(actionsOf).sort()).toEqual([
      "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem",
      "logs:CreateLogStream", "logs:PutLogEvents", "ssm:GetParameter",
    ]);
    expect(statements.find(s => actionsOf(s).includes("dynamodb:PutItem"))?.Condition).toEqual({
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["TV#ANNOUNCEMENTS"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    expect(JSON.stringify(statements)).not.toMatch(/oauth|participant|ACTIVITY#/i);
    template.hasResourceProperties("AWS::IAM::Role", {
      AssumeRolePolicyDocument: { Statement: Match.arrayWith([Match.objectLike({
        Principal: { Service: "scheduler.amazonaws.com" },
        Condition: {
          ArnEquals: { "aws:SourceArn": Match.anyValue() },
          StringEquals: { "aws:SourceAccount": Match.anyValue() },
        },
      })]) },
    });
  });

  test("never turns catalogue text into arbitrary bucket grants", () => {
    const checksum = "a".repeat(64);
    const entry = {
      checksum, fragmentSizes: [12, 300],
      videoObjectKey: `activity-media/${checksum}.mp4`,
      subtitleObjectKey: `activity-media/${"b".repeat(64)}.vtt`,
    };
    expect(activityMediaKeys([entry, entry])).toEqual([entry.videoObjectKey, entry.subtitleObjectKey]);
    for (const invalid of [
      { checksum: "*" }, { videoObjectKey: "activity-media/*.mp4" },
      { subtitleObjectKey: "debate-images/x.vtt" }, { fragmentSizes: [] },
    ]) {
      expect(() => activityMediaKeys([{ ...entry, ...invalid }])).toThrow();
    }
  });

  test("limits Activity to Discord admission, expiring viewers and exact programme objects", () => {
    const { template } = fixture;
    const runtimeVersion = { Ref: "LegacyRuntimeConfigVersion" };
    const runtimePath = "/shittim-chest/production/runtime/";
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-activity",
      Environment: {
        Variables: {
          MEDIA_BUCKET_NAME: "shittim-chest-production-records-media-000000000000",
          OAUTH_CLIENT_SECRET_PARAMETER_NAME: Match.absent(),
          RUNTIME_CONFIG_PARAMETER_NAME: { "Fn::Join": ["", [runtimePath, runtimeVersion]] },
        },
      },
    });
    template.hasResourceProperties("AWS::Lambda::Version", {
      Description: { "Fn::Join": ["", ["Activity runtime=", runtimeVersion]] },
      CodeSha256: { Ref: "RecordsBundleCodeSha256" },
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter(
      (resource) => JSON.stringify(resource.Properties.Roles).includes("ActivityFunctionRole"),
    );
    expect(policies).toHaveLength(1);
    const statements = policies[0]!.Properties.PolicyDocument.Statement as PolicyStatement[];
    const grants = statements.filter((s) => actionsOf(s).some((a) => a.startsWith("dynamodb:")));
    expect(grants).toHaveLength(1);
    expect(grants[0]?.Action).toEqual(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"]);
    expect(grants[0]?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["ACTIVITY#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const secrets = statements.filter((s) => actionsOf(s).includes("ssm:GetParameters"));
    expect(secrets).toHaveLength(1);
    const parameter = (path: string, ...suffix: { Ref: string }[]) => ({
      "Fn::Join": ["", [
        "arn:", { Ref: "AWS::Partition" },
        `:ssm:ap-northeast-1:000000000000:parameter${path}`, ...suffix,
      ]],
    });
    expect(secrets[0]?.Resource).toHaveLength(3);
    expect(secrets[0]?.Resource).toEqual(expect.arrayContaining([
      parameter("/shittim-chest/production/records/discord/oauth/v0001"),
      parameter("/shittim-chest/production/discord/moderator/token"),
      parameter(runtimePath, runtimeVersion),
    ]));
    expect(JSON.stringify(statements)).not.toMatch(/session-hmac|identity-hmac|participant-/);
    const media = statements.filter(s => actionsOf(s).some(a => a.startsWith("s3:")));
    const objects = activityMediaKeys();
    expect(media).toHaveLength(objects.length ? 1 : 0);
    if (objects.length) {
      expect(media.flatMap(actionsOf)).toEqual(["s3:GetObject"]);
      expect(media[0]?.Resource).toEqual(objects.map(key => ({
        "Fn::Join": ["", ["arn:", { Ref: "AWS::Partition" },
          `:s3:::shittim-chest-production-records-media-000000000000/${key}`]],
      })));
    }
    template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      RouteSettings: Match.objectLike({
        "POST /activity/api/join": { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
        "POST /activity/api/token": { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
        "POST /activity/api/state": { ThrottlingRateLimit: 120, ThrottlingBurstLimit: 60 },
        "POST /activity/api/media": { ThrottlingRateLimit: 24, ThrottlingBurstLimit: 24 },
        "POST /activity/api/control": { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 5 },
      }),
    });
    for (const name of ["token", "join", "state", "control", "leave", "media"]) {
      template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: `POST /activity/api/${name}` });
    }
  });

  test("publishes eight isolated aliases behind the Records HTTP API routes", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-auth",
      Handler: "shittim_records.auth_handler.auth_handler",
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-read",
      Handler: "shittim_records.read_handler.read_handler",
      ReservedConcurrentExecutions: 8,
    });
    template.resourceCountIs("AWS::Lambda::Version", 8);
    template.resourceCountIs("AWS::Lambda::Alias", 8);
    template.resourceCountIs("AWS::ApiGatewayV2::Api", 1);
    template.resourceCountIs("AWS::ApiGatewayV2::Route", 60);
    template.resourceCountIs("AWS::ApiGatewayV2::Stage", 1);
    template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      AutoDeploy: true,
      DefaultRouteSettings: {
        ThrottlingBurstLimit: 20,
        ThrottlingRateLimit: 10,
      },
      StageName: "$default",
    });
    const stage = Object.values(
      template.findResources("AWS::ApiGatewayV2::Stage"),
    )[0];
    const accessLogDestination = JSON.stringify(
      stage?.Properties.AccessLogSettings.DestinationArn,
    );
    expect(accessLogDestination).toContain(":log-group:");
    expect(accessLogDestination).toContain("RecordsApiAccessLogs");
    expect(accessLogDestination).not.toContain("Fn::GetAtt");
    expect(accessLogDestination).not.toContain(":*");
    expect(JSON.stringify(stage?.DependsOn)).toContain("RecordsApiAccessLogs");
    const serialized = JSON.stringify(template.toJSON());
    expect(serialized).toContain("GET /api/v1/insights/rankings");
    expect(serialized).toContain("GET /api/v1/insights/affection-rankings");
    expect(serialized).toContain("GET /api/v1/insights/costs");
    expect(serialized).toContain("GET /api/v1/admin/prompts");
    expect(serialized).toContain("POST /api/v1/admin/prompts/apply");
    expect(serialized).toContain("GET /api/v1/admin/prompts/revisions");
    expect(serialized).toContain("GET /api/v1/admin/prompts/revisions/{revision}");
    expect(serialized).toContain("POST /api/v1/admin/prompts/rollback");
    expect(serialized).toContain("GET /api/v1/admin/status");
    expect(serialized).toContain("POST /api/v1/admin/status/refresh");
    expect(serialized).toContain("GET /api/v1/memorial");
    expect(serialized).toContain("POST /api/v1/memorial/upload");
    expect(serialized).toContain("POST /api/v1/memorial/generate");
    expect(serialized).toContain("GET /api/v1/memorial/memories/{cycle}");
    expect(serialized).toContain("POST /api/v1/memorial/reset");
    expect(template.toJSON().Parameters.RecordsBundleCodeSha256.Default).toBeUndefined();
    for (const alias of Object.values(template.findResources("AWS::Lambda::Alias"))) {
      expect(alias.Properties.Name).toBe("live");
    }
  });

  test("rebuilds rankings every 15 minutes without asynchronous retries", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-ranking",
      Handler: "shittim_records.lambda_handlers.ranking_handler",
      MemorySize: 512,
      ReservedConcurrentExecutions: 1,
      Runtime: "python3.15",
      Timeout: 60,
      Environment: {
        Variables: {
          ARCHIVE_TABLE_NAME: "shittim-chest-production-records",
          STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
        },
      },
    });
    template.resourceCountIs("AWS::Events::Rule", 10);
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "rate(15 minutes)",
      State: "ENABLED",
      Targets: [
        {
          Arn: {
            "Fn::GetAtt": [Match.stringLikeRegexp("^RankingFunction"), "Arn"],
          },
          Id: Match.anyValue(),
          RetryPolicy: { MaximumRetryAttempts: 0 },
        },
      ],
    });
    template.resourceCountIs("AWS::Lambda::EventInvokeConfig", 7);
    template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
      FunctionName: {
        Ref: Match.stringLikeRegexp("^RankingFunction"),
      },
      MaximumRetryAttempts: 0,
      Qualifier: "$LATEST",
    });
  });

  test("collects AWS, OpenAI, and Frankfurter cost inputs on bounded schedules", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-cost",
      Handler: "shittim_records.lambda_handlers.cost_handler",
      MemorySize: 512,
      ReservedConcurrentExecutions: 1,
      Runtime: "python3.15",
      Timeout: 300,
      Environment: {
        Variables: {
          OPENAI_ADMIN_KEY_PARAMETER_NAME:
            "/shittim-chest/production/records/openai/admin-key",
          OPENAI_PROJECT_ID_PARAMETER_NAME:
            "/shittim-chest/production/records/openai/project-id",
          STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
        },
      },
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(17 3 * * ? *)",
      State: "ENABLED",
      Targets: [
        {
          Arn: {
            "Fn::GetAtt": [Match.stringLikeRegexp("^CostFunction"), "Arn"],
          },
          Id: Match.anyValue(),
          Input: '{"mode":"aws_fx"}',
          RetryPolicy: { MaximumRetryAttempts: 0 },
        },
      ],
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(37 * * * ? *)",
      State: "ENABLED",
      Targets: [
        {
          Arn: {
            "Fn::GetAtt": [Match.stringLikeRegexp("^CostFunction"), "Arn"],
          },
          Id: Match.anyValue(),
          Input: '{"mode":"openai"}',
          RetryPolicy: { MaximumRetryAttempts: 0 },
        },
      ],
    });
  });

  test("separates the five-minute spend check, Discord publisher and debate gate", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0/5 * * * ? *)", State: "ENABLED",
      Targets: [{
        Arn: { "Fn::GetAtt": [Match.stringLikeRegexp("^CostFunction"), "Arn"] },
        Id: Match.anyValue(), Input: '{"mode":"openai_spend"}',
        RetryPolicy: { MaximumRetryAttempts: 0 },
      }],
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-spend-notice",
      Handler: "shittim_records.spend_notice.handler",
      ReservedConcurrentExecutions: 1,
      Environment: { Variables: {
        SOURCE_TABLE_NAME: Match.anyValue(),
        SHITTIM_RUNTIME_CONFIG_PARAMETER: Match.anyValue(),
        OPENAI_ADMIN_KEY_PARAMETER_NAME: Match.absent(),
      } },
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const statements = (role: string): PolicyStatement[] => policies
      .filter(policy => JSON.stringify(policy.Properties.Roles).includes(role))
      .flatMap(policy => policy.Properties.PolicyDocument.Statement);
    const control = (role: string) => statements(role)
      .filter(item => JSON.stringify(item.Condition ?? {}).includes("CONTROL#OPENAI_SPEND"))
      .flatMap(actionsOf);
    expect(control("CostFunctionRole")).toEqual(["dynamodb:GetItem", "dynamodb:PutItem"]);
    expect(control("SpendNoticeFunctionRole")).toEqual(["dynamodb:GetItem"]);
    expect(control("MobileDebateFunctionRole")).toEqual(["dynamodb:ConditionCheckItem"]);
    const publisher = JSON.stringify(statements("SpendNoticeFunctionRole"));
    expect(publisher).toContain("OPENAI_SPEND#ANNOUNCEMENTS");
    expect(publisher).not.toContain("/records/openai/");
    const cost = statements("CostFunctionRole");
    expect(JSON.stringify(cost)).not.toContain("/moderator");
    const invokes = cost.filter(s => actionsOf(s).includes("lambda:InvokeFunction"));
    expect(invokes).toHaveLength(1);
    expect(invokes[0]?.Resource).toEqual({ "Fn::GetAtt": [expect.stringMatching(/^SpendNoticeFunction/), "Arn"] });
  });

  test("translates Inspector descriptions hourly with isolated least privilege", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-inspector-translation",
      Handler: "shittim_records.lambda_handlers.inspector_translation_handler",
      MemorySize: 512,
      ReservedConcurrentExecutions: 1,
      Runtime: "python3.15",
      Timeout: 300,
      Environment: {
        Variables: {
          ECR_REPOSITORY_NAME: "shittim-chest",
          INSPECTOR_TRANSLATION_API_KEY_PARAMETER_NAME:
            "/shittim-chest/production/records/openai/inspector-translation-api-key",
          STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
        },
      },
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      Description: "Translate unseen active Inspector descriptions hourly at minute 7",
      ScheduleExpression: "cron(7 * * * ? *)",
      State: "ENABLED",
      Targets: [
        {
          Arn: {
            "Fn::GetAtt": [
              Match.stringLikeRegexp("^InspectorTranslationFunction"),
              "Arn",
            ],
          },
          Id: Match.anyValue(),
          RetryPolicy: { MaximumRetryAttempts: 0 },
        },
      ],
    });
  });

  test("isolates memorial API and generation worker resources and permissions", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-memorial-api",
      Handler: "shittim_records.lambda_handlers.memorial_api_handler",
      MemorySize: 1769,
      ReservedConcurrentExecutions: 2,
      Runtime: "python3.15",
      Timeout: 15,
      Environment: {
        Variables: {
          SESSION_TABLE_NAME: "shittim-chest-production-records-sessions",
          SOURCE_TABLE_NAME: { Ref: "SourceDebateTableName" },
          STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
          MEMORIAL_UPLOAD_BUCKET_NAME:
            "shittim-chest-production-records-memorial-upload-000000000000",
          MEDIA_BUCKET_NAME: "shittim-chest-production-records-media-000000000000",
          MEMORIAL_GENERATION_QUEUE_URL: Match.anyValue(),
          OAUTH_CONFIG_PARAMETER_NAME:
            "/shittim-chest/production/records/discord/oauth/v0001",
          SESSION_KEY_PARAMETER_NAME:
            "/shittim-chest/production/records/session-key",
        },
      },
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-memorial-worker",
      Handler: "shittim_records.lambda_handlers.memorial_worker_handler",
      MemorySize: 1024,
      ReservedConcurrentExecutions: 1,
      Runtime: "python3.15",
      Timeout: 300,
      Environment: {
        Variables: {
          ARCHIVE_TABLE_NAME: "shittim-chest-production-records",
          STATISTICS_TABLE_NAME: "shittim-chest-production-records-statistics",
          MEMORIAL_UPLOAD_BUCKET_NAME:
            "shittim-chest-production-records-memorial-upload-000000000000",
          MEDIA_BUCKET_NAME: "shittim-chest-production-records-media-000000000000",
          MEMORIAL_OPENAI_API_KEY_PARAMETER_NAME:
            "/shittim-chest/production/records/openai/memorial-api-key",
          RUNTIME_PROMPTS_PARAMETER_ROOT:
            "/shittim-chest/production/runtime-prompts",
          RUNTIME_PROMPTS_ACTIVE_PARAMETER_NAME:
            "/shittim-chest/production/runtime-prompts/active",
          LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME: Match.anyValue(),
          LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME: Match.anyValue(),
          LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME: Match.anyValue(),
        },
      },
    });
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      EventSourceArn: Match.objectLike({
        "Fn::Join": Match.anyValue(),
      }),
      FunctionName: {
        Ref: Match.stringLikeRegexp("^MemorialWorkerFunction"),
      },
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      ScalingConfig: Match.absent(),
    });

    template.hasResourceProperties("AWS::Lambda::Version", {
      FunctionName: { Ref: Match.stringLikeRegexp("^MemorialApiFunction") },
      CodeSha256: { Ref: "RecordsBundleCodeSha256" },
      Description: "Memorial API memory=1769 MB",
    });
    const aliases = Object.values(template.findResources("AWS::Lambda::Alias"));
    const memorialAlias = aliases.find((alias) =>
      JSON.stringify(alias.Properties.FunctionName).includes("MemorialApiFunction"),
    );
    expect(memorialAlias?.Properties.Name).toBe("live");
    expect(JSON.stringify(memorialAlias?.Properties.FunctionVersion)).toContain(
      "MemorialApiVersion",
    );

    const policies = template.findResources("AWS::IAM::Policy");
    const apiPolicy = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("MemorialApiFunctionRole"),
    );
    const workerPolicy = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("MemorialWorkerFunctionRole"),
    );
    expect(apiPolicy).toBeDefined();
    expect(workerPolicy).toBeDefined();

    const apiText = JSON.stringify(apiPolicy);
    expect(apiText).toContain("SESSION#*");
    expect(apiText).toContain("AFFECTION#REQUESTER#*");
    expect(apiText).toContain("MEMORIAL#REQUESTER#*");
    expect(apiText).toContain("dynamodb:ConditionCheckItem");
    expect(apiText).toContain("dynamodb:EnclosingOperation");
    expect(apiText).not.toContain("dynamodb:TransactWriteItems");
    expect(apiText).toContain("dynamodb:Query");
    expect(apiText).toContain("s3:GetObject");
    expect(apiText).toContain("s3:PutObject");
    expect(apiText).toContain("s3:DeleteObject");
    expect(apiText).toContain("s3:ListBucket");
    expect(apiText).toContain("sqs:SendMessage");
    expect(apiText).toContain("ssm:GetParameters");
    expect(apiText).toContain("/records/discord/oauth/v0001");
    expect(apiText).toContain("/memorials/*");
    expect(apiText).not.toContain("sqs:ReceiveMessage");
    expect(apiText).not.toContain("/records/openai/memorial-api-key");
    expect(apiText).not.toContain("/participants/*");

    const workerText = JSON.stringify(workerPolicy);
    expect(workerText).toContain("MEMORIAL#REQUESTER#*");
    expect(workerText).toContain("dynamodb:GetItem");
    expect(workerText).toContain("dynamodb:UpdateItem");
    expect(workerText).toContain("dynamodb:Query");
    expect(workerText).toContain("/index/gsi3");
    expect(workerText).toContain("/participants/*");
    expect(workerText).toContain("/memorials/*");
    expect(workerText).toContain("s3:GetObject");
    expect(workerText).toContain("s3:PutObject");
    expect(workerText).toContain("s3:DeleteObject");
    expect(workerText).toContain("s3:ListBucket");
    expect(workerText).toContain("/records/openai/memorial-api-key");
    expect(workerText).toContain("/runtime-prompts/active");
    expect(workerText).toContain("/runtime-prompts/r??????????????????????????/*");
    expect(workerText).toContain("/participant-a");
    expect(workerText).toContain("/participant-b");
    expect(workerText).toContain("/participant-c");
    expect(workerText).toContain("sqs:ReceiveMessage");
    expect(workerText).toContain("sqs:DeleteMessage");
    expect(workerText).not.toContain("AFFECTION#REQUESTER#*");
    expect(workerText).not.toContain("SESSION#*");
    expect(workerText).not.toContain("dynamodb:PutItem");
    expect(workerText).not.toContain("dynamodb:TransactWriteItems");

    const apiStatements = apiPolicy?.Properties.PolicyDocument.Statement as PolicyStatement[];
    const uploadDelete = apiStatements.find((statement) =>
      actionsOf(statement).includes("s3:DeleteObject"),
    );
    expect(JSON.stringify(uploadDelete?.Resource)).toContain(
      "shittim-chest-production-records-memorial-upload",
    );
    expect(JSON.stringify(uploadDelete?.Resource)).not.toContain("/memorials/*");
    const apiListStatements = apiStatements.filter((statement) =>
      actionsOf(statement).includes("s3:ListBucket"),
    );
    expect(apiListStatements).toHaveLength(2);
    expect(apiListStatements.map((statement) => statement.Condition)).toEqual(
      expect.arrayContaining([
        { StringLike: { "s3:prefix": ["uploads/*"] } },
        { StringLike: { "s3:prefix": ["memorials/*"] } },
      ]),
    );
    expect(
      apiListStatements.every(
        (statement) => !JSON.stringify(statement.Resource).includes("/*"),
      ),
    ).toBe(true);
    const workerStatements = workerPolicy?.Properties.PolicyDocument.Statement as PolicyStatement[];
    const workerListStatements = workerStatements.filter((statement) =>
      actionsOf(statement).includes("s3:ListBucket"),
    );
    expect(workerListStatements).toHaveLength(1);
    expect(workerListStatements[0]?.Condition).toEqual({
      StringLike: { "s3:prefix": ["memorials/*"] },
    });
    expect(
      workerListStatements.every(
        (statement) => !JSON.stringify(statement.Resource).includes("/*"),
      ),
    ).toBe(true);
    const sourceWrite = apiStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:UpdateItem") &&
        JSON.stringify(statement.Resource).includes("SourceDebateTableName"),
    );
    expect(sourceWrite?.Condition).toEqual({
      StringEquals: {
        "dynamodb:EnclosingOperation": "TransactWriteItems",
      },
      "ForAllValues:StringLike": {
        "dynamodb:LeadingKeys": ["AFFECTION#REQUESTER#*"],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const memorialWrite = apiStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:PutItem") &&
        JSON.stringify(statement.Resource).includes(
          "table/shittim-chest-production-records-statistics",
        ),
    );
    expect(memorialWrite?.Condition).toEqual({
      StringEquals: {
        "dynamodb:EnclosingOperation": "TransactWriteItems",
      },
      "ForAllValues:StringLike": {
        "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    for (const statement of apiStatements.filter((candidate) =>
      actionsOf(candidate).some((action) =>
        [
          "dynamodb:ConditionCheckItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ].includes(action),
      ),
    )) {
      expect(statement.Condition).toMatchObject({
        StringEquals: {
          "dynamodb:EnclosingOperation": "TransactWriteItems",
        },
      });
    }
  });

  test("routes mobile login through the existing Auth integration without new storage or roles", () => {
    const { template } = fixture;
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const authTarget = routes.find(route => route.Properties.RouteKey === "GET /api/v1/session")!.Properties.Target;
    const readTarget = routes.find(route => route.Properties.RouteKey === "GET /api/v1/records")!.Properties.Target;
    expect(routes.find(route => route.Properties.RouteKey === "GET /api/v1/records/sync-index")?.Properties.Target)
      .toEqual(readTarget);
    const expected = [
      "POST /api/v1/auth/mobile/start",
      "GET /api/v1/auth/mobile/authorize",
      "POST /api/v1/auth/mobile/exchange",
      "GET /api/v1/auth/mobile/session",
      "POST /api/v1/auth/mobile/logout",
      "PUT /api/v1/auth/mobile/notifications/device",
      "DELETE /api/v1/auth/mobile/notifications/device",
    ];
    const mobile = routes.filter(route => route.Properties.RouteKey.includes("/auth/mobile/"));
    expect(mobile.map(route => route.Properties.RouteKey).sort()).toEqual(expected.sort());
    for (const route of mobile) expect(route.Properties.Target).toEqual(authTarget);
    template.resourceCountIs("AWS::DynamoDB::Table", 0);
    template.resourceCountIs("AWS::Lambda::Function", recordsFunctionNames.length);
  });

  test("routes archive search, requester options, and follow-ups through the existing Read integration", () => {
    const { template } = fixture;
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const readTarget = routes.find(route => route.Properties.RouteKey === "GET /api/v1/records")!.Properties.Target;
    for (const routeKey of [
      "POST /api/v1/records/search", "GET /api/v1/records/requesters",
      "GET /api/v1/records/{recordId}/follow-ups",
    ]) {
      expect(routes.find(route => route.Properties.RouteKey === routeKey)?.Properties.Target)
        .toEqual(readTarget);
    }
    template.resourceCountIs("AWS::DynamoDB::Table", 0);
    template.resourceCountIs("AWS::Lambda::Function", recordsFunctionNames.length);
  });

  test("keeps Auth, Read, Ranking, Cost, and translation IAM exact and disjoint", () => {
    const { template } = fixture;
    const policies = template.findResources("AWS::IAM::Policy");
    const auth = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("AuthFunctionRole"),
    );
    const read = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("ReadFunctionRole"),
    );
    const ranking = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("RankingFunctionRole"),
    );
    const cost = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("CostFunctionRole"),
    );
    const translation = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("InspectorTranslationFunctionRole"),
    );

    expect(auth).toBeDefined();
    expect(read).toBeDefined();
    expect(ranking).toBeDefined();
    expect(cost).toBeDefined();
    expect(translation).toBeDefined();
    const authText = JSON.stringify(auth);
    const readText = JSON.stringify(read);
    const rankingText = JSON.stringify(ranking);
    const costText = JSON.stringify(cost);
    const translationText = JSON.stringify(translation);
    expect(authText).toContain("dynamodb:TransactWriteItems");
    expect(authText).toContain("/requesters/*");
    expect(authText).not.toContain("/participants/*");
    expect(authText).not.toContain("/index/gsi");
    expect(readText).toContain("dynamodb:BatchGetItem");
    expect(readText).toContain("/index/gsi1");
    expect(readText).toContain("/index/gsi2");
    expect(readText).not.toContain("/index/gsi3");
    expect(readText).toContain("/participants/*");
    expect(readText).toContain("/requesters/*");
    expect(readText).not.toContain("dynamodb:PutItem");
    expect(readText).not.toContain("dynamodb:DeleteItem");
    expect(readText).not.toContain("s3:PutObject");
    expect(readText).toContain("shittim-chest-production-records-statistics");
    expect(readText).toContain("RANKING#AFFECTION");
    expect(readText).toContain("RANKING#AFFECTION#GEN#*");
    expect(readText).not.toContain("RANKING#AFFECTION#CATALOG");
    expect(readText).not.toContain("AFFECTION#SEED");
    expect(readText).not.toContain("/records/openai/admin-key");
    expect(readText).not.toContain("/records/openai/project-id");
    expect(rankingText).toContain("/index/gsi1");
    expect(rankingText).toContain("dynamodb:Query");
    expect(rankingText).toContain("dynamodb:PutItem");
    expect(rankingText).toContain("dynamodb:EnclosingOperation");
    expect(rankingText).toContain("TransactWriteItems");
    expect(rankingText).toContain("AFFECTION#PROFILE");
    expect(rankingText).toContain("RANKING#AFFECTION");
    expect(rankingText).toContain("RANKING#AFFECTION#GEN#*");
    expect(rankingText).toContain("RANKING#AFFECTION#CATALOG");
    expect(rankingText).toContain("dynamodb:BatchGetItem");
    expect(rankingText).toContain("dynamodb:BatchWriteItem");
    expect(rankingText).toContain("dynamodb:DeleteItem");
    expect(rankingText).not.toContain("dynamodb:Scan");
    expect(rankingText).not.toContain("dynamodb:UpdateItem");
    expect(rankingText).not.toContain("/records/openai/");
    const memorialRanking = ranking?.Properties.PolicyDocument.Statement.find(
      (statement: PolicyStatement) => JSON.stringify(statement).includes("MEMORIAL#REQUESTER#*"),
    ) as PolicyStatement;
    expect(actionsOf(memorialRanking)).toEqual(["dynamodb:Query"]);
    expect(memorialRanking.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["MEMORIAL#REQUESTER#*"] },
      "ForAllValues:StringEquals": {
        "dynamodb:Attributes": [
          "PK", "SK", "schema_version", "record_type", "requester_key",
          "cycle", "reset_to_cycle", "participant", "unlocked_participant",
        ],
      },
      StringEquals: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
      Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
    });
    expect(authText).not.toContain("/records/openai/");
    expect(costText).toContain("ce:GetCostAndUsage");
    expect(costText).toContain("ssm:GetParameters");
    expect(costText).toContain("/records/openai/admin-key");
    expect(costText).toContain("/records/openai/project-id");
    expect(costText).toContain("dynamodb:GetItem");
    expect(costText).toContain("dynamodb:PutItem");
    expect(costText).toContain("COLLECTOR#COST");
    expect(costText).toContain("COST#DAILY");
    expect(costText).toContain("FX#DAILY");
    expect(costText).not.toContain("dynamodb:DeleteItem");
    expect(costText).not.toContain("dynamodb:Scan");
    expect(translationText).toContain("ecr:DescribeImages");
    expect(translationText).toContain("inspector2:ListFindings");
    expect(translationText).toContain("ssm:GetParameters");
    expect(translationText).toContain(
      "/records/openai/inspector-translation-api-key",
    );
    expect(translationText).toContain("dynamodb:BatchGetItem");
    expect(translationText).toContain("dynamodb:PutItem");
    expect(translationText).toContain("ADMIN#INSPECTOR_TRANSLATION");
    expect(translationText).not.toContain("/records/openai/admin-key");
    expect(translationText).not.toContain("/records/openai/project-id");
    expect(translationText).not.toContain("dynamodb:DeleteItem");
    expect(translationText).not.toContain("dynamodb:Scan");
  });

  test("isolates ADMIN prompt writes from sanitized read-only status access", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-admin-config",
      Handler: "shittim_records.lambda_handlers.admin_config_handler",
      MemorySize: 512,
      ReservedConcurrentExecutions: 2,
      Runtime: "python3.15",
      Timeout: 15,
      Environment: {
        Variables: {
          RUNTIME_PROMPTS_PARAMETER_ROOT: "/shittim-chest/production/runtime-prompts",
          LEGACY_PERSONA_MODERATOR_PARAMETER_NAME: {
            "Fn::Join": [
              "",
              [
                "/shittim-chest/production/personas/",
                { Ref: "LegacyRuntimeConfigVersion" },
                "/moderator",
              ],
            ],
          },
        },
      },
    });
    const policies = template.findResources("AWS::IAM::Policy");
    const configPolicy = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("AdminConfigFunctionRole"),
    );
    const statusPolicies = [
      ...Object.values(policies),
      ...Object.values(template.findResources("AWS::IAM::ManagedPolicy")),
    ].filter((policy) => JSON.stringify(policy.Properties.Roles)?.includes("AdminStatusFunctionRole"));

    expect(configPolicy).toBeDefined();
    expect(statusPolicies).toHaveLength(7);
    const configText = JSON.stringify(configPolicy);
    const statusText = JSON.stringify(statusPolicies);
    expect(configText).toContain("/records/admin/discord-user-id");
    expect(configText).toContain("/runtime-prompts/r??????????????????????????/*");
    expect(configText).toContain("/personas/");
    expect(configText).toContain("ssm:GetParameter");
    expect(configText).toContain("ssm:GetParameters");
    expect(configText).toContain("ssm:PutParameter");
    expect(configText).toContain("ssm:DeleteParameters");
    expect(configText).toContain("ADMIN#PROMPT");
    expect(configText).toContain("dynamodb:EnclosingOperation");
    expect(configText).toContain('"ssm:Overwrite":"false"');
    expect(configText).toContain('"ssm:Overwrite":"true"');
    expect(configText).toContain('"Effect":"Deny"');
    expect(configText).toContain("dynamodb:DeleteItem");
    expect(configText).not.toContain("cloudwatch:");
    expect(configText).not.toContain("ecs:");
    expect(statusText).not.toContain("ssm:PutParameter");
    expect(statusText).not.toContain("ADMIN#PROMPT");

    const configStatements = configPolicy?.Properties.PolicyDocument.Statement as PolicyStatement[];
    const promptPutStatements = configStatements.filter((statement) =>
      actionsOf(statement).includes("ssm:PutParameter"),
    );
    const promptDeleteStatements = configStatements.filter((statement) =>
      actionsOf(statement).includes("ssm:DeleteParameters"),
    );
    expect(promptPutStatements).toHaveLength(3);
    expect(
      promptPutStatements.find(
        (statement) =>
          statement.Effect === "Allow" &&
          statement.Condition === undefined &&
          JSON.stringify(statement.Resource).includes("/runtime-prompts/active"),
      ),
    ).toBeDefined();
    expect(promptDeleteStatements).toHaveLength(1);
    expect(promptDeleteStatements[0]?.Effect).toBe("Allow");
    expect(JSON.stringify(promptDeleteStatements[0]?.Resource)).toContain(
      "/runtime-prompts/r??????????????????????????/*",
    );
    expect(JSON.stringify(promptDeleteStatements[0]?.Resource)).not.toContain(
      "/runtime-prompts/active",
    );
    expect(
      configStatements.some((statement) => actionsOf(statement).includes("ssm:DeleteParameter")),
    ).toBe(false);
    expect(
      promptPutStatements.find(
        (statement) =>
          statement.Effect === "Allow" &&
          JSON.stringify(statement.Condition) ===
            JSON.stringify({ StringEquals: { "ssm:Overwrite": "false" } }),
      ),
    ).toBeDefined();
    expect(
      promptPutStatements.find(
        (statement) =>
          statement.Effect === "Deny" &&
          JSON.stringify(statement.Condition) ===
            JSON.stringify({ StringEquals: { "ssm:Overwrite": "true" } }),
      ),
    ).toBeDefined();

    const adminWrite = configStatements.find((statement) =>
      actionsOf(statement).includes("dynamodb:DeleteItem"),
    );
    expect(adminWrite?.Condition).toEqual({
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["ADMIN#PROMPT"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
  });

  test("keeps ADMIN status access read-only and least privilege", () => {
    const { template } = fixture;
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-admin-status",
      ReservedConcurrentExecutions: 2,
      Environment: {
        Variables: {
          ADMIN_ALARM_PREFIX: "shittim-chest-production-",
          ADMIN_AWS_ACCOUNT_ID: "000000000000",
          ECS_CONTAINER_NAME: "application",
          RECORDS_PUBLIC_HOSTNAME: { Ref: "RecordsPublicHostname" },
          RUNTIME_STACK_NAME: "ShittimChest-Prod-Runtime",
          RUNTIME_SCHEDULER_NAME: "shittim-chest-production-runtime-reconciler",
          SIGNING_PROFILE_NAME: "shittim_chest_ecr",
          COST_ANOMALY_SUBSCRIPTION_NAME: "shittim-chest-production-cost-anomalies",
          MEMORIAL_UPLOAD_BUCKET_NAME:
            "shittim-chest-production-records-memorial-upload-000000000000",
          MEMORIAL_GENERATION_QUEUE_URL: Match.anyValue(),
          MEMORIAL_GENERATION_DLQ_URL: Match.anyValue(),
        },
      },
    });
    const policies = template.findResources("AWS::IAM::Policy");
    const statusPolicies = Object.values(policies).filter((policy) =>
      JSON.stringify(policy).includes("AdminStatusFunctionRole"),
    );
    const statusManagedPolicies = Object.entries(
      template.findResources("AWS::IAM::ManagedPolicy"),
    ).filter(([, policy]) => JSON.stringify(policy.Properties.Roles)?.includes("AdminStatusFunctionRole"));

    expect(statusPolicies).toHaveLength(5);
    expect(statusManagedPolicies).toHaveLength(2);
    template.hasResource("AWS::Lambda::Function", {
      Properties: { FunctionName: "shittim-chest-production-records-admin-status" },
      DependsOn: Match.arrayWith(statusManagedPolicies.map(([id]) => id).sort()),
    });
    const allStatusPolicies = [...statusPolicies, ...statusManagedPolicies.map(([, policy]) => policy)];
    const statusText = JSON.stringify(allStatusPolicies);

    for (const action of [
      "acm:DescribeCertificate",
      "apigateway:GET",
      "budgets:ViewBudget",
      "ce:GetAnomalySubscriptions",
      "cloudfront:GetDistribution",
      "cloudfront:ListDistributions",
      "cloudformation:DescribeStacks",
      "cloudformation:ListStackResources",
      "cloudwatch:GetMetricData",
      "cloudwatch:GetMetricStatistics",
      "dynamodb:DescribeTable",
      "ecr:DescribeImages",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "events:DescribeRule",
      "inspector2:ListCoverage",
      "inspector2:ListFindingAggregations",
      "inspector2:ListFindings",
      "lambda:GetFunctionConcurrency",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "scheduler:GetSchedule",
      "signer:GetSigningProfile",
      "sns:GetTopicAttributes",
      "sqs:GetQueueAttributes",
      "ssm:DescribeParameters",
    ]) {
      expect(statusText).toContain(action);
    }
    expect(statusText).toContain("/records/admin/discord-user-id");
    expect(statusText).toContain(
      "shittim-chest-production-records-memorial-generation",
    );
    expect(statusText).toContain(
      "shittim-chest-production-records-memorial-generation-dlq",
    );
    expect(statusText).toContain("shittim-chest-production-records-mobile-push.fifo");
    expect(statusText).toContain("shittim-chest-production-records-mobile-push-dlq.fifo");
    expect(statusText).not.toContain("ssm:PutParameter");
    expect(statusText).not.toContain("ssm:DeleteParameters");
    expect(statusText).not.toContain("dynamodb:PutItem");
    expect(statusText).not.toContain("dynamodb:UpdateItem");
    expect(statusText).not.toContain("dynamodb:DeleteItem");
    expect(statusText).not.toContain("sqs:ReceiveMessage");
    expect(statusText).not.toContain("lambda:InvokeFunction");
    expect(statusText).not.toContain("ecs:UpdateService");
    expect(statusText).not.toContain("cloudformation:UpdateStack");
    expect(statusText).not.toContain("cloudformation:DetectStackDrift");
    expect(statusText).not.toContain("sns:ListSubscriptions");
    for (const stackName of [
      "Stateful",
      "ReleaseIdentity",
      "Runtime",
      "Operations",
      "CostGovernance",
      "RecordsStateful",
      "RecordsApplication",
      "RecordsEdge",
    ]) {
      expect(statusText).toContain(`stack/ShittimChest-Prod-${stackName}/*`);
    }

    const statusStatements = allStatusPolicies.flatMap(
      (policy) => policy.Properties.PolicyDocument.Statement,
    ) as PolicyStatement[];
    const statusTaskDefinitionRead = statusStatements.find((statement) =>
      actionsOf(statement).includes("ecs:DescribeTaskDefinition"),
    );
    expect(statusTaskDefinitionRead?.Resource).toBe("*");
    expect(statusTaskDefinitionRead?.Condition).toEqual({
      StringEquals: { "aws:RequestedRegion": "ap-northeast-1" },
    });
    const statusEventBridgeArns = statusStatements
      .filter((statement) => actionsOf(statement).includes("events:DescribeRule"))
      .flatMap((statement) => statement.Resource);
    const eventRules = template.findResources("AWS::Events::Rule");
    // The collector enumerates every Records rule before validating its description.
    expect(Object.values(eventRules).map((rule) => rule.Properties.Description).sort()).toEqual([
      "Rebuild the Records ranking snapshots every 15 minutes",
      "Collect Project-tagged AWS costs and USD/JPY rates daily at 12:17 JST",
      "Collect project-scoped OpenAI organization costs hourly at minute 37",
      "Check organization OpenAI spend every 5 minutes",
      "Translate unseen active Inspector descriptions hourly at minute 7",
      "Recover pending Android record notifications every minute",
      "Collect weekly MomoTalk inputs at 18:00 JST Sunday",
      "Resume checkpointed MomoTalk after bounded SQS invocation chains",
      "Announce readable MomoTalk at 20:00 JST Sunday",
      "Clean up expired debate attachments daily at 12:47 JST",
    ].sort());
    const expectedRuleArns = [
      ...Object.keys(eventRules).map((id) => ({ "Fn::GetAtt": [id, "Arn"] })),
      { "Fn::Join": ["", [
        "arn:", { Ref: "AWS::Partition" },
        ":events:ap-northeast-1:000000000000:rule/shittim-chest-production-abnormal-task-stopped",
      ]] },
    ];
    expect(statusEventBridgeArns).toHaveLength(expectedRuleArns.length);
    expect(statusEventBridgeArns).toEqual(expect.arrayContaining(expectedRuleArns));
    const statusLambdaReads = statusStatements.filter((statement) =>
      actionsOf(statement).includes("lambda:GetFunctionConfiguration"),
    );
    expect(statusLambdaReads).toHaveLength(2);
    const statusLambdaArns = (
      statusLambdaReads.flatMap((statement) => statement.Resource) as Array<{
        readonly "Fn::Join": readonly [
          string,
          ReadonlyArray<string | { readonly Ref: string }>,
        ];
      }>
    ).map((resource) => {
      const [separator, parts] = resource["Fn::Join"];
      expect(separator).toBe("");
      return parts
        .map((part) => {
          if (typeof part === "string") {
            return part;
          }
          expect(part).toEqual({ Ref: "AWS::Partition" });
          return "aws";
        })
        .join("");
    });
    expect(statusLambdaArns.sort()).toEqual(
      [
        "arn:aws:lambda:ap-northeast-1:000000000000:function:shittim-chest-production-discord-ingress",
        "arn:aws:lambda:ap-northeast-1:000000000000:function:shittim-chest-production-discord-status-publisher",
        "arn:aws:lambda:ap-northeast-1:000000000000:function:shittim-chest-production-image-admission",
        ...recordsFunctionNames.map(
          (name) => `arn:aws:lambda:ap-northeast-1:000000000000:function:${name}`,
        ),
        "arn:aws:lambda:ap-northeast-1:000000000000:function:shittim-chest-production-runtime-reconciler",
      ].sort(),
    );
    expect(JSON.stringify(statusLambdaArns)).not.toContain(":function/");
    const statusSessionRead = statusStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:GetItem") &&
        JSON.stringify(statement.Resource).includes(
          "table/shittim-chest-production-records-sessions",
        ),
    );
    expect(statusSessionRead?.Condition).toEqual({
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["SESSION#*"] },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const statusControlRead = statusStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:GetItem") &&
        JSON.stringify(statement.Condition)?.includes("CONTROL#RUNTIME"),
    );
    expect(statusControlRead?.Condition).toEqual({
      "ForAllValues:StringEquals": {
        "dynamodb:LeadingKeys": [
          "CONTROL#RUNTIME",
          "CONTROL#DEBATE",
          "CONTROL#OUTBOX",
        ],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const statusGachaRead = statusStatements.filter((statement) =>
      JSON.stringify(statement.Condition)?.includes("CONTROL#GACHA"),
    );
    expect(statusGachaRead).toEqual([
      {
        Action: "dynamodb:GetItem",
        Effect: "Allow",
        Resource: statusControlRead?.Resource,
        Condition: {
          "ForAllValues:StringEquals": {
            "dynamodb:LeadingKeys": ["CONTROL#GACHA"],
            "dynamodb:Attributes": ["PK", "SK", "record_type", "count"],
          },
          StringEquals: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
          Null: { "dynamodb:LeadingKeys": "false", "dynamodb:Attributes": "false" },
        },
      },
    ]);
    const statusGachaMediaList = statusStatements.filter((statement) =>
      actionsOf(statement).includes("s3:ListBucket"),
    );
    expect(statusGachaMediaList).toEqual([
      {
        Action: "s3:ListBucket",
        Effect: "Allow",
        Resource: {
          "Fn::Join": [
            "",
            [
              "arn:",
              { Ref: "AWS::Partition" },
              ":s3:::shittim-chest-production-records-media-000000000000",
            ],
          ],
        },
        Condition: {
          StringEquals: {
            "s3:prefix": [
              "student-gacha/roster/blue_archive_characters_with_npcs.json",
              "student-gacha/assets/show.gif",
              "student-gacha/assets/blue_archive_school_logos.zip",
              "student-gacha/assets/blue_archive_school_logos_mnc_v1.zip",
              "participants/participant-a/memorial-reference.png",
              "participants/participant-b/memorial-reference.webp",
              "participants/participant-c/memorial-reference.webp",
            ],
          },
          NumericLessThanEquals: { "s3:max-keys": 1 },
        },
      },
    ]);
    expect(statusStatements.flatMap(actionsOf)).not.toContain("s3:GetObject");
    const statusCollectorRead = statusStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:GetItem") &&
        JSON.stringify(statement.Resource).includes(
          "table/shittim-chest-production-records-statistics",
        ) &&
        JSON.stringify(statement.Condition).includes("COLLECTOR#COST"),
    );
    expect(statusCollectorRead?.Condition).toEqual({
      "ForAllValues:StringEquals": {
        "dynamodb:LeadingKeys": [
          "AFFECTION#SEED",
          "COLLECTOR#COST",
          "RANKING#AFFECTION",
        ],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });
    const statusTranslationRead = statusStatements.find(
      (statement) =>
        actionsOf(statement).includes("dynamodb:BatchGetItem") &&
        JSON.stringify(statement.Resource).includes(
          "table/shittim-chest-production-records-statistics",
        ) &&
        JSON.stringify(statement.Condition).includes("ADMIN#INSPECTOR_TRANSLATION"),
    );
    expect(statusTranslationRead?.Condition).toEqual({
      "ForAllValues:StringEquals": {
        "dynamodb:LeadingKeys": ["ADMIN#INSPECTOR_TRANSLATION"],
      },
      Null: { "dynamodb:LeadingKeys": "false" },
    });

    const parameters = template.toJSON().Parameters;
    for (const name of ["RecordsPublicHostname", "LegacyRuntimeConfigVersion"]) {
      expect(parameters[name].Default).toBeUndefined();
    }
    expect(parameters.RuntimeImageDigest).toBeUndefined();
    expect(parameters.BreakGlassImageDigest).toBeUndefined();
    expect(parameters.RecordsCertificateArn).toBeUndefined();
  });

  test("routes affection profiles independently of schema version and bounds stream retries", () => {
    const { template } = fixture;

    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      BisectBatchOnFunctionError: true,
      EventSourceArn: { Ref: "SourceDebateTableStreamArn" },
      FilterCriteria: {
        Filters: [
          {
            Pattern:
              '{"eventName":["MODIFY"],"dynamodb":{"NewImage":{"record_type":{"S":["debate_meta"]},"current_phase":{"S":["completed"]}}}}',
          },
          {
            Pattern:
              '{"eventName":["INSERT","MODIFY"],"dynamodb":{"Keys":{"PK":{"S":[{"prefix":"AFFECTION#REQUESTER#"}]},"SK":{"S":["PROFILE"]}},"NewImage":{"record_type":{"S":["affection_profile"]}}}}',
          },
          {
            Pattern:
              '{"eventName":["REMOVE"],"dynamodb":{"Keys":{"PK":{"S":[{"prefix":"AFFECTION#REQUESTER#"}]},"SK":{"S":["PROFILE"]}}}}',
          },
          {
            Pattern:
              '{"eventName":["INSERT"],"dynamodb":{"Keys":{"PK":{"S":[{"prefix":"GACHA#GUILD#"}]},"SK":{"S":[{"prefix":"RESULT#"}]}}}}',
          },
        ],
      },
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      MaximumRecordAgeInSeconds: 3600,
      MaximumRetryAttempts: 3,
      StartingPosition: "TRIM_HORIZON",
    });
  });

  test("routes gallery reads to Records and confines thumbnail writes to projection workers", () => {
    const { template } = fixture;
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
    const gallery = routes.filter((route) => route.Properties.RouteKey.startsWith("GET /api/v1/gallery"));
    expect(gallery.map((route) => route.Properties.RouteKey).sort()).toEqual([
      "GET /api/v1/gallery",
      "GET /api/v1/gallery/roster",
      "GET /api/v1/gallery/school-logos",
      "GET /api/v1/gallery/thumbnails",
      "GET /api/v1/gallery/{cardId}",
      "GET /api/v1/gallery/{cardId}/original",
    ]);
    expect(gallery.every((route) => JSON.stringify(route.Properties.Target) === JSON.stringify(
      routes.find((route) => route.Properties.RouteKey === "GET /api/v1/records")?.Properties.Target,
    ))).toBe(true);
    const policies = Object.entries(template.findResources("AWS::IAM::Policy"));
    const galleryStatements = (role: string) => policies
      .filter(([id]) => id.startsWith(role))
      .flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement as PolicyStatement[])
      .filter((statement) => /student-gacha\/|GACHA#/.test(JSON.stringify(statement)));
    const read = galleryStatements("ReadFunctionRole");
    expect(read.flatMap(actionsOf).sort()).toEqual([
      "dynamodb:BatchGetItem", "dynamodb:GetItem", "dynamodb:Query", "s3:GetObject", "s3:GetObjectVersion",
    ]);
    const assetRead = read.find((statement) => actionsOf(statement).includes("s3:GetObject"));
    expect(assetRead?.Resource).toHaveLength(3);
    expect(JSON.stringify(assetRead?.Resource)).toContain("student-gacha/assets/blue_archive_school_logos.zip");
    expect(JSON.stringify(assetRead?.Resource)).toContain("student-gacha/assets/blue_archive_school_logos_mnc_v1.zip");
    expect(JSON.stringify(assetRead?.Resource)).toContain("student-gacha/roster/blue_archive_characters_with_npcs.json");
    expect(JSON.stringify(assetRead?.Resource)).not.toContain("*");
    expect(JSON.stringify(read)).not.toContain("GACHA#OFFER#");
    for (const role of ["ProjectorFunctionRole", "BackfillFunctionRole"]) {
      const statements = galleryStatements(role);
      const writes = statements.filter((statement) => actionsOf(statement).includes("s3:PutObject"));
      expect(writes).toHaveLength(1);
      expect(JSON.stringify(writes[0]?.Resource)).toContain("student-gacha/thumbnails/v1/*");
      expect(JSON.stringify(writes[0]?.Resource)).not.toContain("student-gacha/results/");
      const offers = statements.find((statement) => JSON.stringify(statement.Condition).includes("GACHA#OFFER#"));
      expect(offers?.Condition).toHaveProperty(["ForAllValues:StringEquals", "dynamodb:Attributes"], [
        "PK", "SK", "guild_id", "state", "owner_key",
      ]);
    }
    expect(galleryStatements("OgpFunctionRole")).toEqual([]);
  });

  test("keeps source writes and projector scans out of both execution roles", () => {
    const { template } = fixture;
    const policies = template.findResources("AWS::IAM::Policy");
    const serialized = JSON.stringify(policies);
    const projectionPolicies = Object.values(policies).filter((policy) => {
      const value = JSON.stringify(policy);
      return value.includes("ProjectorFunctionRole") || value.includes("BackfillFunctionRole");
    });
    const projectionText = JSON.stringify(projectionPolicies);

    expect(projectionText).not.toContain("dynamodb:DeleteItem");
    expect(projectionText).not.toContain("dynamodb:BatchWriteItem");
    const projectorPolicy = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("ProjectorFunctionRole"),
    );
    expect(projectorPolicy).toBeDefined();
    const projectorText = JSON.stringify(projectorPolicy);
    const backfillPolicy = Object.values(policies).find((policy) =>
      JSON.stringify(policy).includes("BackfillFunctionRole"),
    );
    const backfillText = JSON.stringify(backfillPolicy);
    expect(projectorText).not.toContain("dynamodb:Scan");
    expect(projectorText).toContain("AFFECTION#REQUESTER#*");
    expect(projectorText).toContain("AFFECTION#PROFILE");
    expect(projectorText).toContain("dynamodb:UpdateItem");
    expect(projectorText).toContain("RECORD_LINK_NOTIFICATION");
    expect(projectorText).toContain("ssm:GetParameter");
    expect(projectorText).toContain("/shittim-chest/production/discord/moderator/token");
    expect(backfillText).not.toContain("dynamodb:UpdateItem");
    expect(backfillText).not.toContain("RECORD_LINK_NOTIFICATION");
    expect(backfillText).not.toContain("discord/moderator/token");
    expect(serialized).toContain("dynamodb:Query");
    expect(serialized).toContain("dynamodb:PutItem");
    expect(serialized).toContain("ssm:GetParameters");
    expect(serialized).not.toContain("ssm:GetParameterHistory");
    for (const role of ["ProjectorFunctionRole", "BackfillFunctionRole"]) {
      const archivePolicy = Object.values(policies).find((policy) => {
        const value = JSON.stringify(policy);
        return (
          value.includes(role) &&
          value.includes("dynamodb:PutItem") &&
          value.includes("dynamodb:EnclosingOperation") &&
          value.includes("TransactWriteItems")
        );
      });
      expect(archivePolicy).toBeDefined();
    }

    expect(projectionText).not.toContain('"Action":"dynamodb:TransactWriteItems"');

    for (const role of ["ProjectorFunctionRole", "BackfillFunctionRole"]) {
      const policy = Object.values(policies).find((candidate) =>
        JSON.stringify(candidate).includes(role),
      );
      expect(policy).toBeDefined();
      const statements = policy?.Properties.PolicyDocument.Statement as Array<{
        readonly Action: string | string[];
        readonly Resource: unknown;
        readonly Condition?: unknown;
      }>;
      const archivePutStatements = statements.filter((statement) => {
        const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
        return (
          actions.length === 1 &&
          actions[0] === "dynamodb:PutItem" &&
          JSON.stringify(statement.Resource).includes("table/shittim-chest-production-records") &&
          JSON.stringify(statement.Condition) ===
            JSON.stringify({
              StringEquals: {
                "dynamodb:EnclosingOperation": "TransactWriteItems",
              },
            })
        );
      });
      expect(archivePutStatements).toHaveLength(1);
      expect(archivePutStatements[0]?.Condition).toEqual({
        StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
      });
    }

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "shittim-chest-production-records-projector",
      Environment: {
        Variables: Match.objectLike({
          RECORDS_PUBLIC_HOSTNAME: { Ref: "RecordsPublicHostname" },
          SHITTIM_MODERATOR_TOKEN_PARAMETER:
            "/shittim-chest/production/discord/moderator/token",
          SHITTIM_RUNTIME_CONFIG_PARAMETER: Match.anyValue(),
        }),
      },
    });
    const functions = template.findResources("AWS::Lambda::Function");
    const backfill = Object.values(functions).find(
      (resource) =>
        resource.Properties.FunctionName === "shittim-chest-production-records-backfill",
    );
    expect(backfill?.Properties.Environment.Variables).not.toHaveProperty(
      "SHITTIM_MODERATOR_TOKEN_PARAMETER",
    );
  });

  test("does not recreate the source debate table", () => {
    const { template } = fixture;

    template.resourceCountIs("AWS::DynamoDB::Table", 0);
    expect(template.toJSON().Parameters).toHaveProperty("SourceDebateTableName");
    expect(template.toJSON().Parameters).toHaveProperty("SourceDebateTableStreamArn");
  });

  test("isolates public preview data and private notification invocation", () => {
    const { template } = fixture;
    const policies = Object.entries(template.findResources("AWS::IAM::Policy"));
    const preview = policies.find(([id]) => id.startsWith("OgpFunctionRole"))![1].Properties.PolicyDocument.Statement as PolicyStatement[];
    const actions = preview.flatMap(actionsOf);
    expect(actions).toContain("dynamodb:GetItem");
    expect(actions).not.toContain("dynamodb:Query");
    expect(actions.some((action) => action.startsWith("ssm:"))).toBe(false);
    const text = JSON.stringify(preview);
    expect(text).toContain("PROFILE#REQUESTER");
    expect(text).toContain("dynamodb:Attributes");
    expect(text).not.toContain("SESSION#");
    expect(text).not.toContain("memorial");
    const writes = preview.filter((statement) => actionsOf(statement).includes("s3:PutObject"));
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(writes)).toContain("ogp/records/*");
    const projector = policies.find(([id]) => id.startsWith("ProjectorFunctionRole"))![1];
    const invocations = (projector.Properties.PolicyDocument.Statement as PolicyStatement[])
      .filter((statement) => actionsOf(statement).includes("lambda:InvokeFunction"));
    expect(invocations).toEqual([{
      Effect: "Allow",
      Action: "lambda:InvokeFunction",
      Resource: {
        "Fn::Join": ["", [
          "arn:", { Ref: "AWS::Partition" },
          ":lambda:ap-northeast-1:000000000000:function:shittim-chest-production-records-ogp:live",
        ]],
      },
    }]);
    expect(JSON.stringify(projector)).not.toContain("ogp/records/*");
    for (const route of ["GET /records/{recordId}", "HEAD /records/{recordId}", "GET /og/records/{recordId}/{version}", "HEAD /og/records/{recordId}/{version}"]) {
      template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: route });
    }
  });

  test("has no unacknowledged AWS Solutions findings", () => {
    const { checks, stack } = fixture;

    expect(checks.validateScope(stack).success).toBe(true);
  });
});
