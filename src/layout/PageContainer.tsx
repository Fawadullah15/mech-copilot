import React from 'react';

interface PageContainerProps {
  children: React.ReactNode;
  fullBleed?: boolean;
}

export default function PageContainer({ children, fullBleed = false }: PageContainerProps) {
  return (
    <main
      className={`flex-1 min-w-0 min-h-0 ${
        fullBleed ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden'
      } bg-[#F5F7FB] dark:bg-[#0A1120]`}
    >
      {children}
    </main>
  );
}
