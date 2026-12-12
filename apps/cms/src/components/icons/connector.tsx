import { ComputerIcon, Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ClaudeLogo } from "./brands/claude";
import { CursorLogo } from "./brands/cursor";
import { OpenAILogo } from "./brands/openai";
import { VSCodeLogo } from "./brands/vscode";

// Match exact client metadata or callback origins. A self-reported name
// or a loopback callback alone doesn't identify a desktop application.
const connectors = [
  { Logo: ClaudeLogo, origins: ["https://claude.ai", "https://claude.com"] },
  { Logo: OpenAILogo, origins: ["https://chatgpt.com"] },
  { Logo: CursorLogo, origins: ["cursor:"] },
  {
    Logo: VSCodeLogo,
    origins: [
      "https://vscode.dev",
      "https://insiders.vscode.dev",
      "vscode:",
      "vscode-insiders:",
    ],
  },
];

function origin(value: string | null) {
  if (!value || !URL.canParse(value)) {
    return "";
  }
  const url = new URL(value);
  if (url.username || url.password) {
    return "";
  }
  return url.protocol === "https:" ? url.origin : url.protocol;
}

export function ConnectorIcon({
  clientId,
  redirectUri,
}: {
  clientId: string;
  redirectUri: string | null;
}) {
  const address = clientId.startsWith("https://") ? clientId : redirectUri;
  const identity = origin(address);
  const connector = connectors.find(({ origins }) =>
    origins.includes(identity)
  );
  if (connector) {
    return <connector.Logo className="size-7" />;
  }
  const local =
    redirectUri &&
    URL.canParse(redirectUri) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(redirectUri).hostname);
  return <HugeiconsIcon icon={local ? ComputerIcon : Globe02Icon} size={24} />;
}
