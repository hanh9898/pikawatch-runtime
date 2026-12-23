func Load(db *DB, id string) (*Row, error) {
	row, _ := db.Find(id)
	return row, nil
}
