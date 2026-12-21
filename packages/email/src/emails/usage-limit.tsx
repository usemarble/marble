import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Tailwind,
  Text,
} from "react-email";

import { EmailButton } from "../components/button";
import { EmailFooter } from "../components/footer";
import { EMAIL_CONFIG } from "../lib/config";

export type UsageFeature = "api" | "webhooks";

const FEATURE_NAMES: Record<
  UsageFeature,
  { title: string; unit: string; overHeading: string; pausedHeading: string }
> = {
  api: {
    title: "API Requests",
    unit: "API requests",
    overHeading: "API request limit reached",
    pausedHeading: "API requests paused",
  },
  webhooks: {
    title: "Webhook Events",
    unit: "webhook events",
    overHeading: "Webhook event limit reached",
    pausedHeading: "Webhook deliveries paused",
  },
};

/**
 * Where usage stands. "over" means past the plan's limit but still inside the
 * grace buffer, so nothing is blocked yet; "paused" means blocked.
 */
type UsageState = "approaching" | "over" | "paused";

export interface UsageLimitEmailProps {
  userName?: string;
  feature?: UsageFeature;
  usageAmount?: number;
  limitAmount?: number;
  /**
   * The usage at which the workspace is blocked: the limit plus the plan's
   * grace buffer. Defaults to the limit, for plans without a buffer.
   */
  blockedAt?: number;
  workspaceId?: string;
  /**
   * Whether the workspace has a plan it can move up to. False on the top plan,
   * where telling someone to upgrade is a dead end.
   */
  canUpgrade?: boolean;
  /**
   * When the limit resets - the one fact a blocked customer actually needs.
   *
   * A `Date` rather than a string on purpose: a date-time string without an
   * offset is parsed in the host's timezone, which would disagree with the
   * UTC formatting below and could print the wrong day. Callers parse their
   * own strings, where they know the timezone.
   */
  resetsAt?: Date;
}

function isValidLimit(limit: number): boolean {
  return Number.isFinite(limit) && limit > 0;
}

/** Derived from the numbers, so the copy can never disagree with them. */
function getUsageState(
  usage: number,
  limit: number,
  blockedAt: number
): UsageState {
  if (!isValidLimit(limit)) {
    return "approaching";
  }
  if (usage >= blockedAt) {
    return "paused";
  }
  if (usage >= limit) {
    return "over";
  }
  return "approaching";
}

function formatResetDate(resetsAt?: Date): string | null {
  if (!resetsAt || Number.isNaN(resetsAt.getTime())) {
    return null;
  }
  // Fixed to UTC so the date cannot shift with the sending server's timezone.
  return resetsAt.toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  });
}

function formatNumber(num: number): string {
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1)}M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`;
  }
  return num.toLocaleString("en-US");
}

function formatCount(num: number): string {
  return num.toLocaleString("en-US");
}

export function getUsageLimitSubject({
  feature = "api",
  usageAmount = 0,
  limitAmount = 0,
  blockedAt = limitAmount,
}: UsageLimitEmailProps): string {
  const { title, unit } = FEATURE_NAMES[feature];
  switch (getUsageState(usageAmount, limitAmount, blockedAt)) {
    case "paused":
      return feature === "api"
        ? "API requests to your workspace are paused"
        : "Webhook deliveries to your workspace are paused";
    case "over":
      return `You've used all ${formatCount(limitAmount)} ${unit}`;
    default:
      return `You're approaching your ${title} limit`;
  }
}

/** The paragraph above the usage box once the limit is reached. */
function getLimitReachedCopy(
  state: "over" | "paused",
  feature: UsageFeature,
  limit: number,
  blockedAt: number,
  resetDate: string | null
): string {
  const { unit } = FEATURE_NAMES[feature];
  const until = resetDate
    ? `until ${resetDate}`
    : "until your next billing period starts";
  const allUsed = `Your workspace has used all ${formatCount(limit)} ${unit} included this billing period.`;

  if (state === "over") {
    return feature === "api"
      ? `${allUsed} So your site doesn't go down, we'll keep serving requests up to ${formatCount(blockedAt)}. After that, requests are blocked ${until}.`
      : `${allUsed} So your integrations keep working, we'll keep delivering events up to ${formatCount(blockedAt)}. After that, deliveries are paused ${until}.`;
  }

  const buffer = Math.round(((blockedAt - limit) / limit) * 100);
  const used =
    buffer > 0
      ? `Your workspace has used ${formatCount(blockedAt)} ${unit}: its ${formatCount(limit)} plus the ${buffer}% buffer.`
      : allUsed;

  return feature === "api"
    ? `${used} Requests now get a 429 error ${until}${resetDate ? ", when the count resets" : ""}.`
    : `${used} Webhook deliveries are paused ${until}. Events that happen while deliveries are paused won't be delivered.`;
}

function getNextStepCopy(
  state: "over" | "paused",
  feature: UsageFeature,
  canUpgrade: boolean
): string {
  if (!canUpgrade) {
    return "Reply to this email and we'll raise your limit.";
  }
  if (state === "over") {
    return "Upgrade your plan to raise the limit.";
  }
  return feature === "api"
    ? "Upgrade and requests work again right away."
    : "Upgrade and deliveries start again right away.";
}

export const UsageLimitEmail = ({
  userName,
  feature = "api",
  usageAmount = 75,
  limitAmount = 100,
  blockedAt = limitAmount,
  canUpgrade = true,
  resetsAt,
}: UsageLimitEmailProps) => {
  const logoUrl = EMAIL_CONFIG.getLogoUrl();
  const siteurl = EMAIL_CONFIG.getSiteUrl();
  const billingUrl = `${siteurl}/pricing`;

  const { title, unit, overHeading, pausedHeading } = FEATURE_NAMES[feature];
  const greeting = userName ? `Hi ${userName},` : "Hi there,";
  const limitValid = isValidLimit(limitAmount);
  const state = getUsageState(usageAmount, limitAmount, blockedAt);

  const usageFormatted = formatNumber(usageAmount);
  const limitFormatted = limitValid ? formatNumber(limitAmount) : "N/A";

  const percentage = limitValid
    ? Math.round((usageAmount / limitAmount) * 100)
    : 0;

  const remaining = limitValid ? Math.max(0, limitAmount - usageAmount) : 0;

  const resetDate = formatResetDate(resetsAt);
  const resetsSentence = resetDate
    ? `on ${resetDate}`
    : "at the start of your next billing period";

  let heading: string;
  let introCopy: string;
  let bodyCopy: string;
  if (state === "approaching") {
    heading = `${title} Usage Alert`;
    introCopy = `You've used ${percentage}% of your ${unit} limit for this billing period.`;
    // On the top plan there is nothing to upgrade to, so point at us instead
    // of at a pricing page the customer has already bought the whole of.
    bodyCopy = canUpgrade
      ? `To avoid any interruption to your service, consider upgrading your plan. Your usage resets ${resetsSentence}.`
      : `Your usage resets ${resetsSentence}. If you expect to go over before then, reply to this email and we will raise your limit.`;
  } else {
    heading = state === "over" ? overHeading : pausedHeading;
    introCopy = getLimitReachedCopy(
      state,
      feature,
      limitAmount,
      blockedAt,
      resetDate
    );
    bodyCopy = getNextStepCopy(state, feature, canUpgrade);
  }

  return (
    <Html>
      <Head />
      <Preview>
        {getUsageLimitSubject({
          feature,
          usageAmount,
          limitAmount,
          blockedAt,
        })}
      </Preview>
      <Tailwind>
        <Body className="mx-auto my-auto bg-white px-2 font-sans">
          <Container className="mx-auto my-[40px] max-w-[465px] rounded border border-[#eaeaea] border-solid p-[20px]">
            <Section className="mt-[32px]">
              <Img
                alt="Marble Logo"
                className="mx-auto"
                height="40"
                src={logoUrl}
                width="40"
              />
            </Section>

            <Heading className="my-6 text-center font-medium text-2xl text-black">
              {heading}
            </Heading>

            <Section className="mt-4">
              <Text className="m-0 mb-4 text-[#737373] text-base leading-relaxed">
                {greeting}
              </Text>
              <Text className="m-0 mb-4 text-[#737373] text-base leading-relaxed">
                {introCopy}
                {state === "approaching" ? (
                  <>
                    {" "}
                    You currently have{" "}
                    <strong>{remaining.toLocaleString("en-US")}</strong>{" "}
                    remaining out of {limitFormatted} total.
                  </>
                ) : null}
              </Text>
            </Section>

            <Section
              className="my-6 rounded p-4"
              style={{
                backgroundColor: "#f9fafb",
                border: "1px solid #eaeaea",
              }}
            >
              <Text
                className="m-0 mb-1 text-center text-xs uppercase tracking-wider"
                style={{ color: "#737373" }}
              >
                Current Usage
              </Text>
              <Text className="m-0 text-center font-semibold text-2xl text-black">
                {usageFormatted}{" "}
                <span className="font-normal text-[#737373]">
                  / {limitFormatted}
                </span>
              </Text>
              <Text
                className="m-0 mt-2 text-center text-xs"
                style={{ color: "#737373" }}
              >
                {percentage}% of limit used
              </Text>
            </Section>

            <Section>
              <Text className="m-0 mb-4 text-[#737373] text-base leading-relaxed">
                {bodyCopy}
              </Text>
            </Section>

            {canUpgrade ? (
              <Section className="my-8 text-center">
                <EmailButton href={billingUrl}>View Plans</EmailButton>
              </Section>
            ) : null}

            <Hr className="mx-0 mt-[26px] w-full border border-[#eaeaea] border-solid" />
            <Text className="text-[#666666] text-[12px] leading-[24px]">
              Need help? Send us an email at{" "}
              <Link
                className="text-[#766df8] no-underline"
                href={`mailto:${EMAIL_CONFIG.replyTo}`}
              >
                {EMAIL_CONFIG.replyTo}
              </Link>{" "}
              or message us on our{" "}
              <Link
                className="text-[#766df8] no-underline"
                href="https://discord.marblecms.com"
              >
                Discord server
              </Link>
              .
            </Text>
            <EmailFooter />
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
};

export default UsageLimitEmail;
