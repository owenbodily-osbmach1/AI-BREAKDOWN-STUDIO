@part task
# Rewrite one spoken line of a video
Video: {{title}}. Line {{n}} is spoken from {{time}}.

@part line
## The line now
"{{line}}"

@part fit
## Limits
- It must take about as long to say: {{words}} words now. Use at most {{maxWords}} words.
- Keep the same facts. Do not add a fact, a number or a claim.
- Plain spoken English, as one person talks to another. Write numbers as words.

@part frame
## The picture at that moment
The attached picture is the frame at {{frameTime}}.

@part values
## Values of the voice line now
{{values}}

@part neighbours
## The lines around it
{{neighbours}}

@part rules
## The owner's rules for every video
{{rules}}

@part examples
## Two changes that the owner accepted before
{{examples}}

@part answer
## Your answer
One JSON object and nothing else: {"line": "the new spoken line"}
