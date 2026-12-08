"""Finds and opens MIMIC-IV tables in the local archive for the Python steps (derived layer, dictionary index).

The same rules as the platform's readers and its data check (backend/src/clinical-data/mimic-archive.ts): a table is the member
"<module>/<table>.csv.gz" (as PhysioNet ships it) or "<module>/<table>.csv" (uncompressed) under any folder or none, with the module
folder (hosp, icu) and the file name in lower case; macOS metadata (__MACOSX/) is never a table. Which module holds a table is read
from the data contract, config/data-contract/mimic-iv.json. Standard library only, so it also runs without the .venv packages.
backend/src/clinical-data/tests/data-check.test.ts checks that this file and the TypeScript side find the same members and compute
the same archive fingerprint.
"""
import gzip, hashlib, json, os, zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CONTRACT = os.path.join(ROOT, "config", "data-contract", "mimic-iv.json")
EXTENSIONS = (".csv.gz", ".csv")


def contract():
    with open(CONTRACT, encoding="utf-8") as handle:
        return json.load(handle)


def module_of(table):
    """The module folder (hosp or icu) of a contract table."""
    for entry in contract()["tables"]:
        if entry["table"] == table: return entry["module"]
    raise KeyError(f"{table} is not a table of the data contract ({CONTRACT})")


def table_members(names, module, table):
    """The member names that hold one table; more than one means the archive holds copies."""
    tails = [f"{module}/{table}{extension}" for extension in EXTENSIONS]
    return [name for name in names if not name.startswith("__MACOSX/") and any(name == tail or name.endswith("/" + tail) for tail in tails)]


def member(zf, table):
    """The one member that holds a contract table; a clear error when it is missing or duplicated."""
    module = module_of(table)
    found = table_members(zf.namelist(), module, table)
    if len(found) != 1:
        raise ValueError(f"Expected exactly one {module}/{table}.csv.gz (or .csv) in the archive, found {len(found)}. "
                         "Run the data check (start the workspace or run the setup command again) for what to fix.")
    return found[0]


def open_table(zf, table):
    """A binary stream of one table's CSV text: gunzipped when the member is .csv.gz, as it is when it is .csv."""
    name = member(zf, table)
    raw = zf.open(name)
    return gzip.GzipFile(fileobj=raw) if name.endswith(".gz") else raw


def derived_layer_tables():
    """The contract tables the derived layer is built from, as "hosp/admissions"."""
    return sorted(f"{entry['module']}/{entry['table']}" for entry in contract()["tables"] if "derived_layer" in entry["used_by"])


def archive_fingerprint(archive, tables):
    """Fingerprint of the given tables ("hosp/admissions", ...) of the archive: one line "table<TAB>uncompressed size<TAB>CRC-32" per
    table, sorted, SHA-256, first 16 hex digits (archiveFingerprint in backend/src/clinical-data/data-check.ts). It changes when a
    table's content changes, not when the zip is renamed, re-zipped or its tables move to another folder."""
    with zipfile.ZipFile(archive) as zf:
        infos = {info.filename: info for info in zf.infolist()}
        lines = []
        for name in tables:
            module, table = name.split("/")
            found = table_members(list(infos), module, table)
            if len(found) != 1: raise ValueError(f"Expected exactly one {name}.csv.gz (or .csv) in the archive, found {len(found)}.")
            info = infos[found[0]]
            lines.append(f"{name}\t{info.file_size}\t{info.CRC:08x}")
    return hashlib.sha256("\n".join(sorted(lines)).encode("utf-8")).hexdigest()[:16]


def derived_archive_name(archive):
    """The derived layer's file name next to the archive: the archive's name without a final ".zip", plus "-derived.zip"
    (derivedArchivePath in backend/src/clinical-data/mimic-archive.ts; scripts/setup-new-machine.sh does the same)."""
    name = os.path.basename(archive)
    return (name[:-len(".zip")] if name.endswith(".zip") else name) + "-derived.zip"
