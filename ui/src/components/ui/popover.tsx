import * as React from "react"
import { cn } from "@/lib/utils"
import { Popover as P } from "radix-ui"

const Popover = P.Root, PopoverTrigger = P.Trigger, PopoverClose = P.Close
function PopoverContent({ className, align = "start", sideOffset = 6, ...props }: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content align={align} sideOffset={sideOffset} className={cn("z-50 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none data-open:animate-in data-open:fade-in-0", className)} {...props} />
    </P.Portal>
  )
}
export { Popover, PopoverTrigger, PopoverContent, PopoverClose }
