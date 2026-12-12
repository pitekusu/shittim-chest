import type { AdminService } from "../api/types";
import apigateway from "../assets/aws/api-gateway.svg?no-inline";
import budgets from "../assets/aws/budgets.svg?no-inline";
import cloudformation from "../assets/aws/cloudformation.svg?no-inline";
import cloudfront from "../assets/aws/cloudfront.svg?no-inline";
import dynamodb from "../assets/aws/dynamodb.svg?no-inline";
import ecr from "../assets/aws/elastic-container-registry.svg?no-inline";
import ecs from "../assets/aws/elastic-container-service.svg?no-inline";
import eventbridge from "../assets/aws/eventbridge.svg?no-inline";
import inspector from "../assets/aws/inspector.svg?no-inline";
import lambda from "../assets/aws/lambda.svg?no-inline";
import s3 from "../assets/aws/simple-storage-service.svg?no-inline";
import signer from "../assets/aws/signer.svg?no-inline";
import sns from "../assets/aws/simple-notification-service.svg?no-inline";
import sqs from "../assets/aws/simple-queue-service.svg?no-inline";
import ssm from "../assets/aws/systems-manager.svg?no-inline";

const icons = {
  apigateway,
  cloudformation,
  cloudfront,
  cost_governance: budgets,
  dynamodb,
  ecr,
  ecs,
  eventbridge,
  inspector,
  lambda,
  s3,
  signer,
  sns,
  sqs,
  ssm,
} satisfies Record<Exclude<AdminService, "external">, string>;

export function AdminServiceIcon({ service }: { readonly service: AdminService }) {
  if (service !== "external") {
    return <img alt="" src={icons[service]} width={24} height={24} />;
  }
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9.7" />
      <ellipse cx="12" cy="12" rx="4.2" ry="9.7" />
      <path d="M2.5 12h19" />
    </svg>
  );
}
