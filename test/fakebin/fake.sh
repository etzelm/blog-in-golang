#!/bin/bash
# Stand-ins for the macOS commands the kit uses, for tests on Linux only.
# State lives in $FAKE_STATE. FAKE_COVERED=1: another app takes the front.
S=${FAKE_STATE:?}; me=$(basename "$0"); echo "$me $*" >> "$S/calls.log"
browser() { nohup node "$(dirname "$0")/../fake-browser.mjs" "$@" >> "$S/browser.log" 2>&1 & }
case "$me" in
  lsappinfo) if [ "$1" = front ]; then echo "ASN:0x0-0x343c439:"; else
      app=$(cat "$S/front" 2>/dev/null || echo Finder)
      case "$3" in name) echo "\"$app\" ASN:0x0-0x343c439: (in front) ";; pid) echo "    \"pid\"=$(cat "$S/frontpid" 2>/dev/null || echo 1)";; esac; fi;;
  open) echo Safari > "$S/front"; [ -n "${3:-}" ] && browser webkit desktop "$3"; exit 0;;
  osascript) echo "Google Chrome" > "$S/front"; echo "$*" | sed -n 's/.*Identifier(\([0-9]*\)).*/\1/p' > "$S/frontpid";;
  ioreg) case "$*" in *IOAccelerator*) echo '  "PerformanceStatistics" = {"In use system memory"=734003200,"Alloc system memory"=1}';; *) [ -n "${FAKE_LOCKED:-}" ] && echo '"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes})';; esac; exit 0;;
  pmset) echo "Now drawing from 'Battery Power'";;
  caffeinate) exec sleep 1;;
  xcode-select) echo /Applications/Xcode.app;;
  xcrun) shift; case "$1" in
      list) [ "$2" = devices ] && { awk '{print "    " $2 " (" $1 ") (Booted) "}' "$S/made"; exit 0; }; cat "$(dirname "$0")/../devices.json";;
      create) u="$(printf '%08X' $RANDOM)-0000-4000-8000-$( [[ $3 == *iPad* ]] && echo AAAAAAAAAAAA || echo BBBBBBBBBBBB)"; echo "$u $2" >> "$S/made"; echo "$u";;
      delete) echo "$2" >> "$S/deleted";;
      boot) echo "$2" >> "$S/booted";;
      openurl) browser webkit "$([[ $2 == *AAAAAAAAAAAA ]] && echo ipad || echo iphone)" "$3";;
      shutdown) echo "$2" >> "$S/shutdown";; esac; exit 0;;
esac
