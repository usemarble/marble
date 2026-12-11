export interface Site {
  TITLE: string;
  /** Brand name used at the end of page titles. "Marble" alone is a common word, so search results show the full name. */
  TITLE_SUFFIX: string;
  DESCRIPTION: string;
  EMAIL: string;
  URL: string;
  APP_URL: string;
  TWITTER_URL: string;
  TWITTER_HANDLE: string;
  GITHUB_URL: string;
  DISCORD_URL: string;
}

export const SITE: Site = {
  TITLE: "Marble",
  TITLE_SUFFIX: "Marble CMS",
  DESCRIPTION:
    "Marble is a simple way to manage your blog and media. Write, upload, and publish with a clean interface and simple API.",
  EMAIL: "support@marblecms.com",
  URL: "https://marblecms.com",
  APP_URL: "https://app.marblecms.com",
  TWITTER_URL: "https://x.com/usemarblecms",
  TWITTER_HANDLE: "@usemarblecms",
  GITHUB_URL: "https://github.com/usemarble/marble",
  DISCORD_URL: "https://discord.gg/gU44Pmwqkx",
};
