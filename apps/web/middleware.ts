import { Tracker } from "@usenotra/geo";
import { next } from "@vercel/functions";

const geo = new Tracker({
  token: process.env.NOTRA_GEO_TOKEN ?? "",
  endpoint: "https://ingest.usenotra.com",
});

const CANONICAL_ORIGIN = "https://marblecms.com";

/**
 * The project's production *.vercel.app domain serves the same pages as
 * marblecms.com and gets indexed by search engines. Send it to the real
 * domain. Preview deployments use other hostnames and are not affected.
 */
const REDIRECTED_HOSTS = new Set(["marblecms-web.vercel.app"]);

export default function middleware(
  request: Request,
  context: { waitUntil(promise: Promise<unknown>): void }
) {
  context.waitUntil(geo.track(request));

  const url = new URL(request.url);
  if (REDIRECTED_HOSTS.has(url.hostname)) {
    return Response.redirect(
      `${CANONICAL_ORIGIN}${url.pathname}${url.search}`,
      308
    );
  }

  return next();
}
