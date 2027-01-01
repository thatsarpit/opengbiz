// Executor GBP Manager app (prepared, NOT deployed). Verify mcpHealth/apps
// version against your Executor host before deploying. Approval rule is
// inverted vs the generated default: prompt unless readOnlyHint, exempting
// propose/list-proposals — a destructiveHint-only rule prompts for nothing
// on servers without hints and under-gates non-destructive writes.
withApprovals(await mcpRouter(options), (tool) =>
  toolAnnotations(tool)?.destructiveHint === true ? always() : undefined,
);
