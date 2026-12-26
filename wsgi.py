"""
WSGI entry point for PythonAnywhere.com and private Linux servers (Gunicorn / uWSGI).
"""

from __future__ import annotations

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from server import create_flask_app

application = create_flask_app()
