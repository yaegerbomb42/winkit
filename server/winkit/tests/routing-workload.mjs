// Labels are workload requirements, not inferred from the router under test.
const prompts = {
  pro: [
    'Design a distributed job queue', 'Audit payment handling', 'Find the root cause of stalled jobs',
    'Migrate the account database', 'Diagnose the memory leak', 'Explain this race condition',
    'Fix production data loss', 'Rewrite the dependency resolver', 'Resolve a deadlock in the scheduler',
    'Secure the password reset workflow', 'Investigate intermittent lock failures', 'Plan a rewrite of our build cache',
    'Prevent privilege escalation in role checks', 'Optimize throughput across services', 'Audit auth boundaries',
  ],
  standard: [
    'Implement cursor pagination', 'Add a compact layout toggle', 'Fix keyboard navigation in the modal',
    'Write tests for the date picker', 'Add a retry button', 'Refactor validation into a hook',
    'Implement a CSV importer', 'Display upload progress', 'Add an empty state to the inbox',
    'Fix the resize handler', 'Implement a date range filter', 'Change the default timezone to UTC',
    'Add a settings panel', 'Support duplicate names in the index', 'Review the sorting function',
  ],
  grunt: [
    'Rename the logo file', 'Correct a typo', 'Run the tests', 'Bump the version', 'Format app.ts',
    'Remove trailing whitespace', 'List unused imports', 'Print the node version', 'Update the changelog',
    'Run lint', 'Count the files', 'Show the package name', 'Fix indentation in index.js',
    'Update the readme links', 'Copy the sample config',
  ],
  compactor: [
    'Summarize the thread', 'Extract emails from this text', 'Remember this user preference',
    'Classify support requests', 'Translate these labels', 'Condense this issue', 'Recap the release notes',
    'Compact the old messages', 'Transcribe these notes', 'Parse the citations', 'Categorize these tasks',
    'Summarize this migration plan', 'Extract URLs from this log', 'Label these requests', 'TL;DR this document',
  ],
};
export const tasks = Object.entries(prompts).flatMap(([label, list], group) => list.map((prompt, i) => ({
  label, prompt, inputTokens: [8000, 3000, 900, 6000][group] + i * 127, outputTokens: [1600, 800, 150, 400][group] + i * 11,
})));
export const models = { active: 'claude-sonnet-4-5', pro: 'claude-opus-4-1', local: 'qwen2.5-coder' };
export const settings = { version: 2, activeProfileId: 'active', presetRoutes: {}, profiles: Object.fromEntries(Object.entries(models).map(([id, model]) => [id, {
  id, label: id, providerId: id === 'local' ? 'ollama' : 'anthropic', enabled: true, model, models: [model], modelStates: {}, tierModels: {},
  baseUrl: id === 'local' ? 'http://localhost:11434/v1' : 'https://api.anthropic.com', credentialMeta: { hasSecret: true },
}])) };
export function replay(resolve) {
  return tasks.map(({ prompt, inputTokens }) => {
    const r = resolve(settings, { prompt, contextTokens: inputTokens });
    return [r.tier, r.primary.profileId];
  });
}
