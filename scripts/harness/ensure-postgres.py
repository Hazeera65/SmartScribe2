"""Starts the local PostgreSQL (pgserver) if it is not already running, and prints its socket URI."""
import pgserver

db = pgserver.get_server("/tmp/pgdata", cleanup_mode=None)  # starts the server if needed
print(db.get_uri())
