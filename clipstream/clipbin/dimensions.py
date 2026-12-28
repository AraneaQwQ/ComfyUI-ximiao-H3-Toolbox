"""Pixel dimensions for Clip Bin latent archives, in width/height order."""


def latent_resolution(shape):
    # H3 video tensors are B,C,T,H,W with 24 channels. Preserve the existing
    # stride for other formats accepted by the generic saver.
    stride = 16 if len(shape) == 5 and shape[1] == 24 else 8
    return [shape[4] * stride, shape[3] * stride]


def _correct_legacy(row):
    shape = row.get("video_shape")
    if (row.get("has_latent") is False or row.get("imported")
            or not isinstance(shape, (list, tuple)) or len(shape) != 5
            or not all(type(n) is int and n > 0 for n in shape)
            or shape[1] != 24
            or row.get("resolution") != [shape[4] * 8, shape[3] * 8]):
        return row
    return dict(row, resolution=latent_resolution(shape))


def display_dimensions(entry):
    """Correct only the old x8 signature, never the shared index or files."""
    if entry.get("imported"):
        return entry
    result = _correct_legacy(entry)
    variants = entry.get("variants")
    if isinstance(variants, dict):
        fixed = variants.copy()
        for name in ("一采", "二采"):
            row = variants.get(name)
            if isinstance(row, dict) and row.get("has_latent") is True:
                fixed[name] = _correct_legacy(row)
        result = dict(result, variants=fixed)
    return result
