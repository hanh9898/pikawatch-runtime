def signup(db, name):
    if not db.exists(name):
        return db.insert(name)
    return None
