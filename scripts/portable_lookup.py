"""Bundle the same public recording catalogue logic for the installed iOS app."""
import re
from pathlib import Path


def wrapped_module(path: Path, exports, imports=()):
    code = path.read_text()
    for statement in imports:
        if code.count(statement) != 1:
            raise ValueError(f"Unexpected module import in {path.name}")
        code = code.replace(statement, "")
    for name in exports:
        original = f"export async function {name}("
        if code.count(original) != 1:
            raise ValueError(f"Missing {name} export in {path.name}")
        code = code.replace(original, f"async function {name}(")
    if re.search(r"^(?:import|export)\s", code, re.M):
        raise ValueError(f"Unhandled import/export in {path.name}")
    return "(function () {\n" + code + "\nreturn {" + ", ".join(exports) + "};\n})()"


def bundle(root):
    source = root / "resolver"
    cats = wrapped_module(source / "catalogues.mjs", ["musicBrainz", "wikidata"])
    more = wrapped_module(source / "additional.mjs", ["additionalLookup"])
    main = wrapped_module(source / "resolver.mjs", ["resolveTrack", "handleLookup"], [
        "import '../src/track-core.js';",
        "import { musicBrainz, wikidata } from './catalogues.mjs';",
        "import { additionalLookup } from './additional.mjs';",
    ])
    return "\n".join(["(function () {", "'use strict';",
                      "const {musicBrainz, wikidata} = " + cats + ";",
                      "const {additionalLookup} = " + more + ";",
                      "const {resolveTrack} = " + main + ";",
                      (source / "portable.js").read_text(), "})();"])
