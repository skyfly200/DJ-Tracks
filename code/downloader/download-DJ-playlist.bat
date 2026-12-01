@echo off

REM === CONFIG ===
REM Paths are based on this script's folder so the playlist setup can be moved together.
set "DOWNLOAD_PATH=%~dp0..\..\DJ Tracks"
set "ARCHIVE_FILE=%~dp0archive.txt"
REM The playlist link is not stored here. Pass it as the first argument, or type it when asked.
REM (The dashboard keeps it in DJ Tracks\download_settings.json instead.)
set "URL=%~1"
if "%URL%"=="" set /p "URL=Playlist link: "

REM === RUN yt-dlp ===
REM Uses yt-dlp with Node.js for YouTube JavaScript challenges; see documentation\README.md.
"%~dp0yt-dlp.exe" ^
--js-runtimes node ^
--cookies-from-browser brave ^
-x --audio-format mp3 --audio-quality 2 ^
--embed-metadata --embed-thumbnail ^
--output "%(artist,creator,uploader|Unknown Artist)s - %(track,title)s [%(id)s].%(ext)s" ^
--download-archive "%ARCHIVE_FILE%" ^
--write-info-json ^
-P "%DOWNLOAD_PATH%" ^
"%URL%"

echo.
echo Done!
pause