# Executor GBP Manager (prepared example)

Not deployed. Before deploying: export the currently deployed app source and
diff it against `index.ts`; pin `apps` to the version your Executor host
reports; verify the `mcpHealth` signature. Rotate `MCP_BEARER_TOKEN` at
registration (Cloudflare Secret + Executor connect form, same session, never
chat). Never put the approval or dashboard token in Executor. After deploy
verify: read tool runs without prompt, write tool prompts and decline runs
nothing, `gbp_propose_write` does not prompt, old bearer gets 401, and save
the deployed source back to the repo.
