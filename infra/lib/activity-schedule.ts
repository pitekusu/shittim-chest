import { aws_scheduler as scheduler, aws_iam as iam, aws_lambda as lambda, Stack } from "aws-cdk-lib";
import catalog from "../../services/records/src/shittim_records/assets/activity.json" with { type: "json" };

interface Timetable {
  readonly episodes: readonly { episodeId: string; version: number; durationMs: number }[];
  readonly schedule: readonly { episodeId: string; version: number; scheduledAt: string }[];
}

// A single stable schedule survives empty timetables and removals. Scheduler has
// minute precision. Wake one minute early and let the sender check the exact
// slot, year and current time before touching Discord, including on retries.
export function noticeSchedule({ episodes, schedule }: Timetable) {
  if (!schedule.length) return { state: "DISABLED", scheduleExpression: "cron(0 0 1 1 ? *)" };
  const instants = schedule.flatMap(slot => {
    const start = Date.parse(slot.scheduledAt);
    const item = episodes.find(e => e.episodeId === slot.episodeId && e.version === slot.version);
    if (!item || !Number.isSafeInteger(start) || start % 60_000 ||
        !/(?:Z|[+-]\d\d:\d\d)$/.test(slot.scheduledAt) ||
        !Number.isSafeInteger(item.durationMs) || item.durationMs < 1 || item.durationMs > 1_200_000) {
      throw new Error("Invalid Activity broadcast time or episode");
    }
    return [new Date(start - 240_000), new Date(start + item.durationMs - 60_000)];
  });
  const field = (pick: (date: Date) => number) =>
    [...new Set(instants.map(pick))].sort((a, b) => a - b).join(",");
  const minute = field(d => d.getUTCMinutes());
  const hour = field(d => d.getUTCHours());
  const day = field(d => d.getUTCDate());
  const month = field(d => d.getUTCMonth() + 1);
  // A cron expression can match extra combinations. The Lambda ignores those
  // before accessing SSM. Bound the expression even with a dense calendar.
  const sparse = `cron(${minute} ${hour} ${day} ${month} ? *)`;
  const scheduleExpression = sparse.length <= 256 ? sparse : `cron(${minute} ${hour} * * ? *)`;
  return { state: "ENABLED", scheduleExpression };
}

export function scheduleActivityNotices(stack: Stack, publisher: lambda.IFunction) {
  const group = new scheduler.CfnScheduleGroup(stack, "ActivityNoticeGroup", {
    name: "shittim-chest-production-tv",
  });
  const role = new iam.Role(stack, "ActivityNoticeSchedulerRole", {
    assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com", {
      conditions: {
        ArnEquals: { "aws:SourceArn": group.attrArn },
        StringEquals: { "aws:SourceAccount": stack.account },
      },
    }),
    inlinePolicies: {
      Publish: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            actions: ["lambda:InvokeFunction"], resources: [publisher.functionArn],
          }),
        ],
      }),
    },
  });
  new scheduler.CfnSchedule(stack, "ActivityNoticeSchedule", {
    name: "shittim-chest-production-tv-notice",
    groupName: group.ref,
    flexibleTimeWindow: { mode: "OFF" },
    scheduleExpressionTimezone: "UTC",
    ...noticeSchedule(catalog),
    target: {
      arn: publisher.functionArn,
      input: JSON.stringify({ source: "aws.scheduler", time: "<aws.scheduler.scheduled-time>" }),
      retryPolicy: { maximumEventAgeInSeconds: 120, maximumRetryAttempts: 2 },
      roleArn: role.roleArn,
    },
  });
}
