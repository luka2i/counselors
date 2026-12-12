// Native and Codex profiles must address the same local server used at setup.
// Never persist a URL containing credentials, a path, or a remote origin.
export function localOllamaHost(
  value = process.env.OLLAMA_HOST,
): string | undefined {
  if (!value) return;
  const match =
    /^(?:(https?):\/\/)?(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?\/?$/i.exec(
      value,
    );
  if (
    !match ||
    (match[3] && (Number(match[3]) === 0 || Number(match[3]) > 65535))
  )
    throw new Error(
      'Local Ollama profiles require a loopback OLLAMA_HOST. Use a custom profile for remote servers.',
    );
  const [, protocol, hostname, port] = match;
  const defaultPort = protocol
    ? protocol.toLowerCase() === 'https'
      ? '443'
      : '80'
    : '11434';
  return `${protocol?.toLowerCase() ?? 'http'}://${hostname.toLowerCase()}:${Number(port ?? defaultPort)}`;
}

export function cloudTag(id: string) {
  return /(?:^|[:-])cloud(?::latest)?$/i.test(id);
}
