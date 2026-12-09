# dmgbuild settings for booth's download window (BOO-281). Run by desktop/dmg/build.sh:
#   dmgbuild -s settings.py -D app=<booth.app> -D background=<background.png> booth <out.dmg>
# Icon spots are window points and must match background.py.
import os

app = defines["app"]  # noqa: F821 (dmgbuild provides defines)
name = os.path.basename(app)

format = "UDZO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}

background = defines["background"]  # noqa: F821; dmgbuild finds background@2x.png beside it
# Finder's window size includes its ~28pt title bar; the content area is the background's 600×400.
window_rect = ((200, 160), (600, 428))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False

icon_size = 112
text_size = 13
icon_locations = {
    name: (150, 104),
    "Applications": (450, 104),
    # Hidden files show on Macs set to show them: park them outside the window.
    ".background.tiff": (150, 700),
    ".DS_Store": (300, 700),
}
