import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/auth/session";
import PageClient from "./page-client";

export const metadata: Metadata = {
  title: "Authorize application - Marble",
  robots: { index: false, follow: false },
};

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Better Auth sends MCP clients' authorization requests here, with a signed
 * query, at three points: before sign-in, to choose a workspace, and for
 * consent. One page covers all three: it sends signed-out users to log in and
 * back, then asks for a workspace and consent on one screen.
 */
export default async function OAuthConsentPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        query.append(key, item);
      }
    }
  }
  const oauthQuery = query.toString();

  const clientId = query.get("client_id");
  const expiresAt = Number(query.get("exp"));
  if (!(clientId && query.get("sig"))) {
    return <PageClient error="invalid" />;
  }
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 < Date.now()) {
    return <PageClient error="expired" />;
  }

  const session = await getServerSession();
  const returnTo = encodeURIComponent(`/oauth/consent?${oauthQuery}`);
  if (!session) {
    redirect(`/login?from=${returnTo}`);
  }
  if (!session.user.emailVerified) {
    // Signed in but unverified: finish verification, then come back here.
    redirect(
      `/verify?email=${encodeURIComponent(session.user.email)}&from=${returnTo}`
    );
  }

  let redirectHost: string | null = null;
  try {
    redirectHost = new URL(query.get("redirect_uri") ?? "").host;
  } catch {
    redirectHost = null;
  }

  return (
    <PageClient
      activeWorkspaceId={
        (session.session as { activeOrganizationId?: string | null })
          .activeOrganizationId ?? null
      }
      clientId={clientId}
      oauthQuery={oauthQuery}
      redirectHost={redirectHost}
      requestedScopes={(query.get("scope") ?? "").split(" ").filter(Boolean)}
      user={{
        name: session.user.name,
        email: session.user.email,
        image: session.user.image ?? null,
      }}
    />
  );
}
