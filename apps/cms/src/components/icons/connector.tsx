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

export function ConnectorIcon({
  origin,
  redirectUri,
}: {
  origin?: string | null;
  redirectUri?: string | null;
}) {
  const connector = connectors.find(({ origins }) =>
    origins.includes(origin ?? "")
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
