import { getPlanTrialDays } from "@marble/billing";

const proTrialDays = getPlanTrialDays("pro");

/**
 * Only advertised while the plan actually has a trial configured, so we can
 * never promise one we do not offer.
 */
const trialFAQ = proTrialDays
  ? [
      {
        question: "Do you offer a free trial?",
        answer: `Yes! The Pro plan includes a ${proTrialDays}-day free trial. You can try all Pro features risk-free for ${proTrialDays} days. If you don't cancel during the trial period, your subscription will automatically renew at the full price. You can cancel anytime during the trial period without being charged.`,
      },
    ]
  : [];

export const FAQs: {
  question: string;
  answer: string;
}[] = [
  {
    question: "What is Marble?",
    answer:
      "Marble is a headless CMS designed specifically for managing blogs, changelogs, and articles. It provides a simple interface for creating and organizing content, along with a powerful API to fetch and display it on your website or app.",
  },
  {
    question: "How does Marble work?",
    answer:
      "Marble is a headless CMS that provides content management through a simple API. You can create, edit and manage content through our dashboard, then fetch it via our API to display on your website or app.",
  },
  {
    question: "Is Marble free?",
    answer:
      "Yes, Marble is free to use with generous limits on all core features. We also offer paid plans for teams needing higher limits and advanced features.",
  },
  {
    question: "Who is Marble for?",
    answer:
      "Marble is for developers, writers, and teams who want a simple, reliable CMS for content-driven sites without the complexity of traditional CMS platforms.",
  },
  {
    question: "Do I need technical knowledge to use Marble?",
    answer:
      "No technical knowledge is required to use our content management dashboard. However, to integrate the API with your website or app, basic development experience is helpful. We provide detailed documentation and templates to make integration easy.",
  },
  {
    question: "What kind of content can I manage?",
    answer:
      "Marble is primarily focused on managing blog posts, changelogs, articles, and static pages. We support rich text, images, and videos to help you create engaging content for your blog or documentation site.",
  },
  {
    question: "Is there a limit on API requests?",
    answer:
      "Free accounts include 5,000 API requests per month. We implement fair usage policies to prevent abuse, but typical usage patterns are well within our limits.",
  },
  {
    question: "Can I import content from elsewhere?",
    answer:
      "Yes, you can import content from elsewhere by simply pasting a markdown file into the editor or using the import button on the posts page.",
  },
  {
    question: "Is Marble SEO friendly?",
    answer:
      "Yes, Marble is SEO friendly. We provide a field for every data you might need to generate an SEO optimized page.",
  },
  {
    question: "What frameworks work best with Marble?",
    answer:
      "Marble is framework agnostic but works best with frameworks that support server-side rendering (SSR) and static site generation (SSG).",
  },
  {
    question: "Can I manage multiple blogs or projects?",
    answer:
      "Yes, you can manage multiple blogs or projects by creating multiple workspaces. Each workspace is independent and can have its own set of users and content.",
  },
  {
    question: "Is Marble open source?",
    answer:
      "Yes, Marble is 100% open source. You can find the source code on <a href='https://github.com/usemarble/marble' target='_blank' rel='noopener' aria-label='Marble GitHub repository'>GitHub</a>.",
  },
];

export const PRICING_FAQS: {
  question: string;
  answer: string;
}[] = [
  {
    question: "How are plans billed?",
    answer:
      "Our plans are billed per workspace. This means you can invite as many team members as your plan allows to a workspace without any extra charges per member.",
  },
  ...trialFAQ,
  {
    question: "How do I get a refund?",
    answer:
      "To request a refund, please contact us at <a href='mailto:support@marblecms.com'>support@marblecms.com</a> within 7 days of your purchase. We're also available on X at <a href='https://x.com/usemarblecms' target='_blank' rel='noopener'>usemarblecms</a> and on our <a href='https://discord.gg/gU44Pmwqkx' target='_blank' rel='noopener'>Discord</a> channel.",
  },
  {
    question: "Can I change my plan later?",
    answer:
      "Yes, you can upgrade or downgrade your plan at any time from your workspace billing settings. Prorated charges or credits will be applied automatically.",
  },
  {
    question: "What payment methods do you accept?",
    answer:
      "We accept all major credit cards, including Visa, Mastercard, and American Express. All payments are processed securely via <a href='https://polar.sh' target='_blank' rel='noopener'>Polar</a>.",
  },
  {
    question: "What happens when I downgrade my plan?",
    answer:
      "When you downgrade, you'll retain access to paid features until the end of your current billing cycle. Afterward, your workspace will be moved to the Free plan, and some features may become unavailable.",
  },
  {
    question: "Can I cancel anytime?",
    answer:
      "Yes, you can cancel your subscription at any time from your workspace billing settings. Your subscription will remain active until the end of your current billing period, and you won't be charged for the next cycle.",
  },
  {
    question: "What happens if I exceed my plan limits?",
    answer:
      "If you exceed your plan's API request, storage, or webhook limits, we'll notify you. For API requests, you may experience rate limiting. We recommend upgrading to Pro if you consistently exceed limits, or you can monitor your usage in the dashboard.",
  },
  {
    question: "Can I have multiple workspaces on one plan?",
    answer:
      "Each workspace requires its own subscription. If you want multiple workspaces on a paid plan, you'll need to subscribe separately for each workspace. However, you can have unlimited workspaces on the Free plan.",
  },
  {
    question: "Is there a discount for annual billing?",
    answer:
      "Yes! When you choose annual billing, you save about 17% compared to monthly billing. The Pro plan is $200 per year (equivalent to about $16.67/month) instead of $20/month when billed monthly.",
  },
];
