// ChatGPT's interactive Google login normally omits prompt. Ask Google to
// show its own chooser. Keep silent requests and explicit prompts intact.
export function accountChooserURL(spec) {
  const url = URL.parse(spec);
  if (url?.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth" ||
      url.username || url.password || url.hash) return null;
  const params = url.searchParams;
  const callbacks = params.getAll("redirect_uri");
  if (callbacks.length !== 1 || callbacks[0] !== "https://auth.openai.com/api/accounts/callback/google" ||
      params.get("response_type") !== "code" || !params.get("client_id") ||
      params.has("prompt") || params.has("request") || params.has("request_uri")) return null;
  // Append only. Don't re-encode state, nonce, PKCE or the return address.
  return spec + "&prompt=select_account";
}
