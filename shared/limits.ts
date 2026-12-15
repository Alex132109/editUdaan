/**
 * How many dev servers LiveGrid will keep alive at once. Every running project
 * holds a Node/dev-server process plus its watchers, so a hard ceiling keeps a
 * laptop responsive instead of letting old previews pile up in the background.
 */
export const MAX_CONCURRENT_RUNS = 2

