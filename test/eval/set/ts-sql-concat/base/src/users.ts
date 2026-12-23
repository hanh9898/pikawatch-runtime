export function findUser(db: Db, name: string) {
  return db.query('SELECT * FROM users WHERE name = ?', [name]);
}
