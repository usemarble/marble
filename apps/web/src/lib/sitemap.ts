import type { SitemapItem } from "@astrojs/sitemap";
import { Marble } from "@usemarble/sdk";
import { COMPARISONS } from "./constants/compare";

/**
 * Adds <lastmod> to sitemap entries whose content has a real update date.
 *
 * - Blog posts, changelog entries and legal pages use the post's updatedAt
 *   from Marble.
 * - /blog and /changelog use their newest entry's date.
 * - Comparison pages use the date their sources were last checked.
 *
 * Pages without a trustworthy date (the home page, landing pages) are left
 * without <lastmod>, because a date that changes on every deploy teaches
 * search engines to ignore it.
 *
 * The lookup is built once per build. If Marble can't be reached, the
 * sitemap is written without dates instead of failing the build.
 */

type LastmodLookup = Map<string, Date>;

interface DatedPost {
  slug: string;
  updatedAt: Date | string;
  category?: { slug: string } | null;
}

function latest(dates: Date[]) {
  return dates.reduce<Date | undefined>(
    (newest, date) => (!newest || date > newest ? date : newest),
    undefined
  );
}

function toValidDate(value: Date | string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date;
}

export function normalizePath(url: string) {
  const { pathname } = new URL(url);
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

export function buildLastmodLookup(posts: DatedPost[]): LastmodLookup {
  const lookup: LastmodLookup = new Map();
  const blogDates: Date[] = [];
  const changelogDates: Date[] = [];

  for (const post of posts) {
    const date = toValidDate(post.updatedAt);
    if (!date) {
      continue;
    }

    const category = post.category?.slug;
    if (category === "changelog") {
      lookup.set(`/changelog/${post.slug}`, date);
      changelogDates.push(date);
    } else if (category === "legal") {
      lookup.set(`/${post.slug}`, date);
    } else {
      lookup.set(`/blog/${post.slug}`, date);
      blogDates.push(date);
    }
  }

  const newestPost = latest(blogDates);
  if (newestPost) {
    lookup.set("/blog", newestPost);
  }

  const newestChange = latest(changelogDates);
  if (newestChange) {
    lookup.set("/changelog", newestChange);
  }

  const checkedDates: Date[] = [];
  for (const comparison of COMPARISONS) {
    const date = toValidDate(`${comparison.checked} UTC`);
    if (date) {
      lookup.set(`/compare/${comparison.slug}`, date);
      checkedDates.push(date);
    }
  }

  const newestCheck = latest(checkedDates);
  if (newestCheck) {
    lookup.set("/compare", newestCheck);
  }

  return lookup;
}

async function fetchAllPosts(apiKey: string): Promise<DatedPost[]> {
  const marble = new Marble({ apiKey });
  const pages = await marble.posts.list({ limit: 100 });
  const posts: DatedPost[] = [];

  for await (const page of pages) {
    posts.push(...page.result.posts);
  }

  return posts;
}

let lookupPromise: Promise<LastmodLookup> | undefined;

function getLookup() {
  if (!lookupPromise) {
    lookupPromise = (async () => {
      const apiKey = process.env.MARBLE_API_KEY;
      if (!apiKey) {
        console.warn(
          "[sitemap] MARBLE_API_KEY is not set, so posts get no <lastmod>."
        );
        return buildLastmodLookup([]);
      }

      try {
        return buildLastmodLookup(await fetchAllPosts(apiKey));
      } catch (error) {
        console.warn(
          "[sitemap] Could not load posts from Marble, so posts get no <lastmod>.",
          error
        );
        return buildLastmodLookup([]);
      }
    })();
  }

  return lookupPromise;
}

export async function addLastmod(item: SitemapItem): Promise<SitemapItem> {
  const lookup = await getLookup();
  const date = lookup.get(normalizePath(item.url));

  return date ? { ...item, lastmod: date.toISOString() } : item;
}
