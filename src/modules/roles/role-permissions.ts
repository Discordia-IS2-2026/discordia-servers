// Helper
/* Transforms something like this:
unionRolePermissions([
  { permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
  { permissions: ['SEND_MESSAGES', 'CONNECT_VOICE'] },
]);
Into this:
['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']
*/
export const unionRolePermissions = (
  roles: readonly { permissions: readonly string[] }[],
): string[] => [...new Set(roles.flatMap((role) => role.permissions))].sort();
