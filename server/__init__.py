"""Server package for the Comprehensive PM System."""

from .app import create_flask_app, run_server

__all__ = ["create_flask_app", "run_server"]
