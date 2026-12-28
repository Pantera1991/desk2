export type McpOperation = {
  action: "reconnect" | "enable" | "disable" | "authenticate";
  name: string;
};

export type McpServer = {
  name: string;
  status: "connected" | "pending" | "auth" | "failed" | "disabled" | "unknown";
  reason?: "refused" | "host" | "timeout" | "missing" | "closed" | "connection" | null;
};

export const isMcpName = (name: string) =>
  /^[\p{L}\p{N} _.:\-]{1,240}$/u.test(name) && /[\p{L}\p{N}]/u.test(name);

export function parseMcpOperation(args: string): McpOperation | null {
  const match = /^(reconnect|enable|disable)[ \t]+([^\r\n]+)$/u.exec(args);
  if (!match) return null;
  const action = match[1] as McpOperation["action"];
  const name = match[2].trim();
  return isMcpName(name) ? { action, name } : null;
}
