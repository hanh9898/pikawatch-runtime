def signup(db, name):
    return db.insert_unique(name)
