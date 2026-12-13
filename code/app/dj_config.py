"""Where the DJ music library lives. The analysis scripts import MUSIC_DIR from here.

Set the DJ_LIBRARY_DIR environment variable to use another folder. Otherwise the default is the
Windows path the library was built on.
"""
import os

DEFAULT_LIBRARY_DIR = r'E:\DJ Library\DJ Tracks'
MUSIC_DIR = os.environ.get('DJ_LIBRARY_DIR', DEFAULT_LIBRARY_DIR)
