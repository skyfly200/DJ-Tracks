// Lets the web app tell it is running inside the desktop shell, if it ever
// needs to (for example to hide "run dashboard_server.py" hints).
'use strict';
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('djTracksDesktop', {
  isDesktop: true,
  platform: process.platform,
});
