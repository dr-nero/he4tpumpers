#!/usr/bin/env python3
"""Storyboard prompts for HE4TPUMPERS 60-second demo video (4 x 15s parody scenes).

IMPORTANT: No copyrighted character names are used anywhere in prompts — only
original 2D adult sci-fi cartoon parody visual descriptions.
"""

from __future__ import annotations

CHARACTER_REFS = {
    "scientist": {
        "filename": "scientist.png",
        "prompt": (
            "2D adult sci-fi cartoon parody style, bold clean black ink outlines, flat vibrant "
            "cel-shaded colors, crisp modern TV animation aesthetic. Cynical elderly inventor in a "
            "slightly rumpled white lab coat over a teal crew-neck t-shirt, wild spiky pale-blue "
            "hair, tired heavy bags under wide intense eyes, sarcastic smirk, holding up a modern "
            "smartphone in one hand, full upper body from waist up, three-quarter front view, "
            "centered on a plain solid neutral light-grey studio background, no text, no watermark."
        ),
    },
    "homeowner": {
        "filename": "homeowner.png",
        "prompt": (
            "2D adult sci-fi cartoon parody style, bold clean black ink outlines, flat vibrant "
            "cel-shaded colors, crisp modern TV animation aesthetic matching a cynical cartoon "
            "inventor co-star. Nervous stammering teenage homeowner boy with messy rounded brown "
            "hair, wide anxious eyes, subtle sweat drop on temple, wearing a plain bright yellow "
            "t-shirt, holding crumpled paper utility bills in both hands, full upper body from "
            "waist up, three-quarter front view, centered on a plain solid neutral light-grey "
            "studio background, no text, no watermark."
        ),
    },
}

SHARED_STYLE_DIRECTIVE = (
    "2D adult sci-fi cartoon parody animation style matching both reference images: bold clean "
    "black ink outlines, flat vibrant cel-shaded colors, expressive mouth lip-sync and dynamic "
    "2D TV animation smears. Use the two uploaded images strictly as character design references "
    "(not starting frames): the first reference image is the cynical elderly inventor in a white "
    "lab coat over a teal shirt with spiky pale-blue hair and bags under his eyes; the second "
    "reference image is the nervous teenage homeowner in a plain yellow t-shirt with messy brown "
    "hair. "
    "CRITICAL FRAMING: Single continuous unbroken 2D cartoon shot, no scene cuts. Keep BOTH "
    "characters and all key props framed cleanly within the right 70% of the 16:9 screen "
    "(center-right and right third) throughout the entire 15 seconds; keep the entire left 30% "
    "vertical strip uncluttered plain background wall or room depth with no faces, text, or key "
    "action so a vertical portrait smartphone screen overlay fits cleanly along the left edge. "
    "VOICE CONSISTENCY: The elderly inventor speaks in a fast-talking, raspy, manic sarcastic "
    "gravelly voice. The teenage homeowner speaks in a high-pitched, shaky, anxious stammering "
    "voice. Crisp studio-quality dialogue audio, no subtitles or on-screen text."
)

SCENES = [
    {
        "id": 1,
        "slug": "scene1",
        "title": "Arrival & Photo Dump",
        "filename": "scene1.mp4",
        "duration": 15,
        "prompt": (
            f"{SHARED_STYLE_DIRECTIVE}\n\n"
            "SETTING: Bright suburban German house front hallway with a coat rack, wooden staircase "
            "going down to a dark basement on the far right, and a plain neutral beige wall/floor "
            "occupying the lower-left quadrant.\n"
            "[0-9s] The cynical elderly inventor bursts energetically through the front door on the "
            "right side of the frame, striding into the center-right hallway while rapidly snapping "
            "smartphone photos in every direction (crisp rapid phone camera shutter clicks and subtle "
            "screen flashes). The nervous teenage homeowner trails just behind him on the far right, "
            "clutching crumpled utility bills. The elderly inventor grins manically toward the "
            "camera and says in his raspy fast-talking voice: \"Installers waste half their lives "
            "filling out checklists by hand! Watch this: one messy photo dump, zero clipboard!\"\n"
            "[9-15s] The elderly inventor pockets a rapid burst of snaps smugly while the teenage "
            "homeowner nervously shuffles his feet on the right, sweating and glancing warily toward "
            "the dim basement doorway, stammering in his shaky high-pitched voice: \"Aw jeez, my "
            "basement's super dark and my roof looks kinda weird...\""
        ),
    },
    {
        "id": 2,
        "slug": "scene2",
        "title": "Asbestos Roof & Old Meter Cabinet",
        "filename": "scene2.mp4",
        "duration": 15,
        "prompt": (
            f"{SHARED_STYLE_DIRECTIVE}\n\n"
            "SETTING: Dimly lit concrete suburban basement. On the right wall hangs a very old 1974 "
            "wooden meter backboard cabinet with an antique black analog electricity meter, round "
            "white ceramic screw-in fuses, and tangled wires. Keep the lower-left corner dark "
            "uncluttered concrete floor and wall.\n"
            "[0-6s] Positioned on the center-right, the elderly inventor aims his smartphone "
            "flashlight beam directly onto the old wooden fuse board on the right wall, illuminating "
            "the ceramic screw fuses (faint electrical hum). Standing beside him on the far right, "
            "the nervous teenager gestures proudly at the vintage board with an awkward smile and "
            "says in his shaky voice: \"That wooden fuse box is vintage! Totally fine for a heat "
            "pump, right?\"\n"
            "[6-15s] A sharp red alert chime pings from the phone. The elderly inventor whips his "
            "head around with wild bulging eyes and waves his glowing smartphone inches from the "
            "teenager's face, shouting sarcastically in his raspy manic voice: \"Fine?! Our copilot "
            "flagged your screw-in fire hazard and an asbestos roof in four hundred milliseconds!\""
        ),
    },
    {
        "id": 3,
        "slug": "scene3",
        "title": "Caught Lying — Photo vs Transcript Conflict",
        "filename": "scene3.mp4",
        "duration": 15,
        "prompt": (
            f"{SHARED_STYLE_DIRECTIVE}\n\n"
            "SETTING: Narrow basement utility corridor with a closed utility closet door on the "
            "right side and plain tiled wall/floor occupying the lower-left quadrant.\n"
            "[0-6s] Standing awkwardly in front of the utility closet door on the right half of the "
            "frame, the teenage homeowner sweats profusely, waving both hands defensively while "
            "clutching his crumpled utility bills, stammering frantically in his high-pitched shaky "
            "voice: \"I swear we only have a tiny heater under the sink!\"\n"
            "[6-15s] With a loud dramatic wooden door creak, the cynical elderly inventor reaches "
            "past him from center-right and yanks the closet door wide open, revealing a massive "
            "old wall-mounted gas boiler and a towering 200-liter cylindrical hot water storage tank "
            "packed with pipes right behind the panicked teenager. The inventor thrusts his phone "
            "toward the huge tank with a smug accusing grin, speaking in his raspy fast-talking "
            "voice: \"Our pipeline cross-checked your transcript against the photo! That's a "
            "200-liter tank, genius—caught in 4K with cited evidence!\""
        ),
    },
    {
        "id": 4,
        "slug": "scene4",
        "title": "Missing Photo Fixed & Closer",
        "filename": "scene4.mp4",
        "duration": 15,
        "prompt": (
            f"{SHARED_STYLE_DIRECTIVE}\n\n"
            "SETTING: Cleanly lit concrete basement wall on the right side featuring a closed grey "
            "industrial house service connection box (HAK) with thick power cable conduit. Keep the "
            "lower-left quadrant uncluttered concrete wall and floor.\n"
            "[0-6s] On the center-right, the elderly inventor leans forward and snaps a crisp "
            "close-up photo of the grey house connection box on the right wall with his smartphone "
            "(bright camera shutter snap followed by a cheerful emerald success chime). The teenage "
            "homeowner peers over his shoulder from the far right, eyes wide with genuine amazement, "
            "saying in his shaky eager voice: \"Whoa, it actually knows what's missing?\"\n"
            "[6-15s] The elderly inventor smoothly spins toward the camera on the right half of the "
            "frame, flashing a wildly smug grin, holding up his glowing green smartphone in one hand "
            "and giving an exaggerated heroic thumbs-up with the other, delivering the punchline in "
            "his raspy triumphant voice: \"Snapped the connection box, checklist updated live, zero "
            "second visits! Ship with HE4TPUMPERS!\""
        ),
    },
]
