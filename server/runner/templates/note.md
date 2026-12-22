@part task
# One change to a finished video

Video: {{title}} ({{w}} x {{h}}, {{fps}} frames per second, {{lengthS}} seconds).
The owner watched it and left one note. Do what the note asks, and nothing else.

@part note
## The note
Time: {{time}}
Tags: {{tags}}
"{{note}}"

@part thread
## What was said about this note before
{{thread}}

@part rejected
## Changes the owner rejected before (oldest first)
Each of these was already tried for this note, and the owner rejected it. Do not make the same change again. Text inside <data source="owner"> is the owner's own words, exactly as they wrote them.
{{rejected}}

@part frame
## The picture
The attached picture is the exact frame at {{frameTime}}. {{box}}

@part target
## The part that the note is about
{{target}}

@part values
## Its values now
{{values}}

@part neighbours
## The script around it
{{neighbours}}

@part source
## Where it is in the code
{{source}}

@part rules
## The owner's rules for every video
{{rules}}

@part locks
## Locked: these must look and sound the same after your change
{{locks}}

@part examples
## Two changes that the owner accepted before
{{examples}}

@part keep
## What must not change
- Everything outside {{time}}, unless the note itself asks for the whole video.
- The spoken words, unless the note asks for new words.
- Facts and numbers on the screen. Never invent a fact, a number or a source.
- Links, pictures, sound files, and every file of the Studio (names with "studio" or "override").

@part overrides
## First choice: change settings, not code
If settings alone can do it, do not edit any file. Answer with a patch of these settings. Give only the fields that change. Any other field is refused.

```ts
interface Patch {
  captions?: { font?: {{fonts}}; sizePx?: number; color?: "#rrggbb"; keyColor?: "#rrggbb"; y?: number /* 0 top to 1 bottom */; animation?: "pop" | "none" | "fade"; text?: { [captionId]: string } }; // style fields change EVERY caption
  graphics?: { [graphicId]: { text?: string; dx?: number; dy?: number; scale?: number; color?: "#rrggbb"; hide?: boolean } }; // dx, dy in pixels
  music?: { file?: string; gain?: number; startS?: number };
  gaps?: { [lineNumber]: number };   // seconds of silence before the line
  takes?: { [lineNumber]: string };  // the id of another voice take
  lines?: { [lineNumber]: string };  // new spoken words; a new voice take is made
  grade?: { brightness?: number; contrast?: number; saturation?: number; warmth?: number }; // brightness, contrast, saturation: 1 = no change (0.9 is a little less). warmth: 0 = no change, -1 cold, 1 warm. This changes the WHOLE video
}
```
Ids that exist: {{ids}}

If the note asks for another reading of a spoken line with the same words, answer with kind "retake" and the line number. The Studio records new takes and picks the best one.

@part codeAgent
## Second choice: change the code
If settings cannot do it, edit the code in the current folder. You have only file tools. You cannot run anything: the Studio checks and builds the result itself.
- Make the smallest edit that does the job. Keep the style of the file.
- Do not start programs, use the network, read environment settings or use absolute paths in code. Such a change is refused.

@part codeJson
## Second choice: change the code
If settings cannot do it, change the code below. Give exact replacements. "old" must be in the file exactly once, copied letter for letter, with enough text around it. Keep it small.
- Do not start programs, use the network, read environment settings or use absolute paths in code. Such a change is refused.

{{files}}

@part answer
## Your answer
End with one JSON object and nothing after it. "reply" is one short plain sentence to the owner: what you changed and where. No file names, no jargon.

{{answer}}

@part retry
## Your last try was not used
{{retry}}
Fix this one problem. Everything above still holds.
