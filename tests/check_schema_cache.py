"""Run with ComfyUI's Python: python tests/check_schema_cache.py /path/to/ComfyUI"""

import asyncio
import importlib.util
import sys
from pathlib import Path


def check(comfy_root, toolbox_root):
    sys.path.insert(0, str(comfy_root))
    spec = importlib.util.spec_from_file_location(
        "toolbox_schema_test", toolbox_root / "__init__.py",
        submodule_search_locations=[str(toolbox_root)],
    )
    toolbox = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = toolbox
    spec.loader.exec_module(toolbox)

    originals = [
        *toolbox.MOTION_NODES, *toolbox.CLIP_NODES, *toolbox.STAGE_NODES,
        *toolbox.LONG_NODES, *toolbox.PROMPT_NODES, *toolbox.REFS_NODES,
    ]
    # Warm the real parent classes before registering their variants. Starting
    # with cold parents fails to reproduce the queue-time type mismatch.
    parents = {
        parent for node in originals for parent in node.__mro__[1:]
        if parent.__module__.startswith(spec.name) and "define_schema" in vars(parent)
    }
    assert parents, "no Toolbox node parents found"
    for parent in sorted(parents, key=lambda node: len(node.__mro__)):
        parent.GET_NODE_INFO_V1()

    checked = set()
    for reverse in (False, True):
        registered = asyncio.run(toolbox.ToolboxExtension().get_node_list())
        assert len(registered) == len(originals)
        order = list(reversed(registered)) if reverse else registered
        for node in order:
            schema = node.FINALIZE_SCHEMA()
            info = node.GET_NODE_INFO_V1()
            assert node.RETURN_TYPES == info["output"], (
                schema.node_id, node.RETURN_TYPES, info["output"],
            )
            assert node.RETURN_NAMES == info["output_name"], schema.node_id
            assert node.OUTPUT_IS_LIST == [out.is_output_list for out in schema.outputs], schema.node_id
            assert node.OUTPUT_TOOLTIPS == [out.tooltip for out in schema.outputs], schema.node_id
            assert node.DESCRIPTION == schema.description, schema.node_id
            assert node.OUTPUT_NODE == schema.is_output_node, schema.node_id
            assert node.INPUT_IS_LIST == schema.is_input_list, schema.node_id
            assert node.ACCEPT_ALL_INPUTS == schema.accept_all_inputs, schema.node_id
            assert node.NOT_IDEMPOTENT == schema.not_idempotent, schema.node_id
            assert node.HAS_INTERMEDIATE_OUTPUT == schema.has_intermediate_output, schema.node_id
            checked.add(schema.node_id)
        assert len(checked) == len(registered), "duplicate registered node IDs"

    print(f"Checked {len(checked)} registered Toolbox nodes in both orders with warm parent caches.")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    comfy_root = Path(sys.argv[1]).resolve()
    toolbox_root = Path(sys.argv[2]).resolve() if len(sys.argv) == 3 else Path(__file__).resolve().parents[1]
    sys.argv[1:] = ["--cpu"]
    check(comfy_root, toolbox_root)
