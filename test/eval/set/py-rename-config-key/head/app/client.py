from app.config import TIMEOUT

def connect():
    return Client(timeout=TIMEOUT)
