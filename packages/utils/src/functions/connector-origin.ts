// Return only the metadata origin or callback scheme/host, never a path or query.
export function connectorOrigin(clientId: string, redirectUri: string | null) {
  const value = clientId.startsWith("https://") ? clientId : redirectUri;
  if (!value || !URL.canParse(value)) {
    return null;
  }
  const url = new URL(value);
  if (url.username || url.password) {
    return null;
  }
  return url.protocol === "https:" ? url.origin : url.protocol;
}
