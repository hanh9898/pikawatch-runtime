export function canEdit(user: User): boolean {
  return user.role === 'admin';
}
