from app.store import save

def handle(x):
    try:
        save(x)
    except ValueError:
        return 400
