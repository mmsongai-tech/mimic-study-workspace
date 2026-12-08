# Sourced by scripts/start-workspace.sh and scripts/setup-new-machine.sh (bash, from the repository folder); not run on its own.
#
# The two client-guide steps the scripts send people back to, by name: the step numbers differ between the Mac and the Windows
# guide (docs/client-guide/), so messages never use numbers. GUIDE_STEPS in backend/src/question-workspace/startup-checks.ts holds
# the same names.
install_step_zh="安装指南里“一条命令完成安装”那一步"; install_step_en="the guide's \"Install with one command\" step"
start_step_zh="安装指南里“每次使用”那一步"; start_step_en="the guide's \"Every time you use it\" step"
#
# archive_check PATH STEP
#   Returns 0 when PATH names a file. Otherwise sets archive_zh and archive_en to the reason and the fix (Chinese, then English) and
#   returns 1. STEP is "install" or "start": the guide step whose whole command the "not set" message tells the user to copy. The
#   messages are word for word those of archiveProblem in backend/src/question-workspace/startup-checks.ts
#   (backend/src/question-workspace/tests/startup-checks.test.ts compares them). They need no Node, so setup can name them before
#   Node is installed. What is inside the file is checked by data_check.
#
# The archive must stay one zip (it is read with unzip); a folder usually means Safari unzipped it.
archive_check() {
  local archive="$1" step_zh="$start_step_zh" step_en="$start_step_en"
  if [ "$2" = install ]; then step_zh="$install_step_zh"; step_en="$install_step_en"; fi
  archive_zh=""; archive_en=""
  if [ -z "$archive" ]; then
    archive_zh="没有告诉平台 MIMIC 数据文件在哪里。请复制${step_zh}的整条命令（含 MIMIC_LOCAL_ARCHIVE=…）再运行。"
    archive_en="The platform was not told where the MIMIC data file is. Copy the whole command of $step_en (including MIMIC_LOCAL_ARCHIVE=…) and run it again."
  elif [ ! -e "$archive" ]; then
    archive_zh="找不到文件：$archive。请检查路径（macOS 可把 zip 文件拖进终端窗口得到准确路径）。请确认 mimic-iv-3.1.zip 在个人文件夹的 mimic 文件夹里（Windows：Ubuntu 里的 ~/mimic 文件夹，不是 C 盘），名字没有变成 mimic-iv-3.1 (1).zip。"
    archive_en="File not found: $archive. Check the path (on macOS, drag the zip file into the Terminal window to get the exact path). Make sure mimic-iv-3.1.zip is in the mimic folder of your home folder (Windows: ~/mimic inside Ubuntu, not drive C) and its name has not changed to mimic-iv-3.1 (1).zip."
  elif [ -d "$archive" ]; then
    archive_zh="$archive 是一个文件夹，不是 zip 文件。请保留下载的 mimic-iv-3.1.zip 原样、不要解压（Safari 可能已自动解压），并把路径指向这个 .zip 文件。如果 .zip 已经不在了，请在 Safari → 设置 → 通用 中取消勾选\"下载后打开‘安全的’文件\"，然后重新下载。"
    archive_en="$archive is a folder, not a zip file. Keep the downloaded mimic-iv-3.1.zip zipped (Safari may have unzipped it) and point to the .zip file. If the .zip is gone, turn off Safari → Settings → General → \"Open 'safe' files after downloading\" and download it again."
  else
    return 0
  fi
  return 1
}

# data_check PATH STEP [BUILDS]
#   Runs the data check (backend/src/entrypoints/data-check.ts; docs/DATA_REQUIREMENTS.md) on the zip PATH: the tables and columns
#   the platform reads, unreadable members and other formats, the layout and version, and the derived layer next to it. It reads
#   the zip's directory and each table's header line only. The findings go to the arrays data_level (block or warn), data_code,
#   data_zh and data_en, the verdict (ok, warn or block) to data_verdict. Returns 0 when the check ran, whatever its verdict, and 1
#   when it could not run (no Node, or the npm packages are not installed), with its error text in data_error. STEP is "install"
#   or "start". BUILDS (install only) names the builds that will run, comma-separated (derived_layer, dictionary_index): a table
#   only they read is then needed. The words are those of checkArchiveData (backend/src/clinical-data/data-check.ts), which the
#   server prints too.
data_check() {
  local output line tab kind level code zh en
  tab="$(printf '\t')"
  data_level=(); data_code=(); data_zh=(); data_en=(); data_verdict=""; data_error=""
  # Its exit status is 1 for a blocked archive; the verdict line says so, so a caller under set -e is not stopped here.
  output="$(node --import tsx backend/src/entrypoints/data-check.ts --archive "$1" --step "$2" ${3:+--builds "$3"} 2>&1)" || true
  while IFS= read -r line; do
    case "$line" in
      "finding$tab"*) IFS="$tab" read -r kind level code zh en <<EOF
$line
EOF
        data_level+=("$level"); data_code+=("$code"); data_zh+=("$zh"); data_en+=("$en") ;;
      "result$tab"*) data_verdict="${line#result$tab}" ;;
      *) [ -n "$line" ] && data_error="$data_error$line
" ;;
    esac
  done <<EOF
$output
EOF
  case "$data_verdict" in ok|warn|block) return 0 ;; esac
  return 1
}

# data_print_start: prints the findings of data_check as scripts/start-workspace.sh shows them, on stderr: a blank line, "[停止]" and
# "[Stopped]" for each problem that stops the start, "[注意]" and "[Note]" for each warning, a blank line (dataCheckText in
# backend/src/question-workspace/startup-checks.ts prints the same).
data_print_start() {
  local index=0
  [ "${#data_level[@]}" -eq 0 ] && return 0
  printf '\n' >&2
  while [ "$index" -lt "${#data_level[@]}" ]; do
    if [ "${data_level[$index]}" = block ]; then printf '[停止] %s\n[Stopped] %s\n' "${data_zh[$index]}" "${data_en[$index]}" >&2
    else printf '[注意] %s\n[Note] %s\n' "${data_zh[$index]}" "${data_en[$index]}" >&2; fi
    index=$((index + 1))
  done
  printf '\n' >&2
}
