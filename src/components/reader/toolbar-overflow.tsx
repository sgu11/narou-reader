'use client';

import { MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/lib/i18n/client';

interface ToolbarOverflowProps {
  children: ReactNode;
  menuItems: ReactNode;
  menuFooter?: ReactNode;
}

export function ToolbarOverflow({ children, menuItems, menuFooter }: ToolbarOverflowProps) {
  const { t } = useTranslation();
  const moreControlsLabel = t('reader.moreControls');

  return (
    <>
      <div className="hidden items-center gap-2 sm:flex">{children}</div>

      <div className="relative shrink-0 sm:hidden">
        <TooltipProvider>
          <DropdownMenu>
            <Tooltip>
              <DropdownMenuTrigger asChild>
                <TooltipTrigger asChild>
                  <IconButton
                    icon={MoreHorizontal}
                    label={moreControlsLabel}
                    className="size-9 rounded-full border-border bg-transparent text-muted hover:border-border-strong hover:bg-surface-strong/60 hover:text-foreground min-[360px]:size-10"
                  />
                </TooltipTrigger>
              </DropdownMenuTrigger>
              <TooltipContent>{moreControlsLabel}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[12rem] rounded-xl p-1.5">
              {menuItems}
              {menuFooter ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="p-0 font-normal">{menuFooter}</DropdownMenuLabel>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </TooltipProvider>
      </div>
    </>
  );
}
