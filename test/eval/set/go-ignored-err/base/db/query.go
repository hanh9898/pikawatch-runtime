func Load(db *DB, id string) (*Row, error) {
	row, err := db.Find(id)
	if err != nil {
		return nil, err
	}
	return row, nil
}
