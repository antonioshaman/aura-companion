// Local is a workspace, never a CLI backend. Keep the last CLI available on exit.
export const providerChanged = "aura:home-provider";
export function chooseProvider(provider: "local" | "claude" | "codex") {
  localStorage.setItem("cc-home-local", String(provider === "local"));
  if (provider !== "local") localStorage.setItem("cc-backend", provider);
  window.dispatchEvent(new Event(providerChanged));
}
