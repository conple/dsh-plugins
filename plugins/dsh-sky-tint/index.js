/**
 * Host half of the sky-tint bundle.
 *
 * The plugin has no Host behaviour: it only needs one row in the profile so the
 * Client module system mounts the browser half (`./client`), which owns the
 * dynamic color layer. Keeping this export empty means the plugin cannot fail
 * at Host activation.
 */
export function apply() {}
