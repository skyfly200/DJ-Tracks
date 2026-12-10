"""Where the DJ music library lives. Every analysis script imports MUSIC_DIR from here.

Set the DJ_LIBRARY_DIR environment variable to point at a different folder; otherwise the default below is used.
The default is the Windows path the project was built on.
"""
import os

DEFAULT_LIBRARY_DIR = r'E:\DJ Library\DJ Tracks'
MUSIC_DIR = os.environ.get('DJ_LIBRARY_DIR', DEFAULT_LIBRARY_DIR)
