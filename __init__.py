"""Experimental integration candidate; pending full coexistence verification."""
from comfy_api.latest import ComfyExtension
from .storage_migration import migrate_on_startup
from .prompt.nodes import NODE_LIST as PROMPT_NODES
from .prompt.server import register_prompt_routes
from .refs.nodes import NODE_LIST as REFS_NODES
from .clipstream.clipbin import NODE_LIST as CLIP_NODES
from .clipstream.clipbin.v2_nodes import STAGE_NODES
from .clipstream.motion_context import NODE_LIST as MOTION_NODES
from .clipstream.clipbin.clip_bin_api import register_clip_bin_routes
from .clipstream.clipbin.clip_stage import register_clip_stage_router
from .clipstream.motion_context.nodes import register_chain_routes
from .director.server import register_director_routes
from .long_video.comfyui.nodes import NODE_LIST as LONG_NODES
from .long_video.comfyui.server_api import register_h3lvm_routes
from .long_video.comfyui.video_compare import register_video_compare_routes

WEB_DIRECTORY = './web'


# ComfyUI V3 fills these class attributes lazily. An inherited, populated
# value prevents it from initializing the concrete node's own metadata.
_SCHEMA_CACHE_FIELDS = (
    'SCHEMA', '_DESCRIPTION', '_CATEGORY', '_EXPERIMENTAL', '_DEPRECATED',
    '_DEV_ONLY', '_API_NODE', '_OUTPUT_NODE', '_HAS_INTERMEDIATE_OUTPUT',
    '_INPUT_IS_LIST', '_OUTPUT_IS_LIST', '_RETURN_TYPES', '_RETURN_NAMES',
    '_OUTPUT_TOOLTIPS', '_NOT_IDEMPOTENT', '_ACCEPT_ALL_INPUTS',
)


def _isolate_schema_cache(node_class):
    for name in _SCHEMA_CACHE_FIELDS:
        if name not in vars(node_class):
            setattr(node_class, name, None)
    return node_class


def toolbox_class(original):
    class ToolboxNode(original):
        @classmethod
        def define_schema(cls):
            schema = original.define_schema()
            schema.node_id = 'AmiaomiaoH3_' + schema.node_id
            return schema
    ToolboxNode.__name__ = 'Toolbox_' + original.__name__
    return _isolate_schema_cache(ToolboxNode)


class ToolboxExtension(ComfyExtension):
    async def get_node_list(self):
        return (
            [toolbox_class(n) for n in [*MOTION_NODES, *CLIP_NODES, *STAGE_NODES, *LONG_NODES]]
            + [_isolate_schema_cache(n) for n in [*PROMPT_NODES, *REFS_NODES]]
        )


def _isolate_released_clip(data):
    # Queued prompts can start before free_memory runs. V1 cache signatures
    # include extra literal inputs, but only declared inputs reach load_clip.
    from uuid import uuid4
    graph = data.get('prompt') if isinstance(data, dict) else None
    if not isinstance(graph, dict):
        return data

    def source(link):
        if isinstance(link, list) and len(link) == 2 and isinstance(link[0], str):
            node = graph.get(link[0])
            if isinstance(node, dict):
                return node
        return {}

    for node in graph.values():
        if not isinstance(node, dict) or node.get('class_type') != 'AmiaomiaoH3_ReleaseTextEncoder':
            continue
        inputs = node.get('inputs') or {}
        if not isinstance(inputs, dict):
            continue
        enabled = inputs.get('enabled', False)
        switch = source(enabled)
        if switch.get('class_type') in ('easy boolean', 'PrimitiveBoolean'):
            enabled = (switch.get('inputs') or {}).get('value', enabled)
        if enabled is False or enabled == 0:
            continue
        loader = source(inputs.get('clip'))
        if loader.get('class_type') == 'CLIPLoader' and isinstance(loader.get('inputs'), dict):
            loader['inputs']['_h3_release_run'] = uuid4().hex
    return data


async def comfy_entrypoint():
    from server import PromptServer
    PromptServer.instance.add_on_prompt_handler(_isolate_released_clip)
    migrate_on_startup()
    register_prompt_routes()
    register_clip_bin_routes()
    register_clip_stage_router()
    register_chain_routes()
    register_h3lvm_routes()
    register_video_compare_routes()
    register_director_routes()
    return ToolboxExtension()
