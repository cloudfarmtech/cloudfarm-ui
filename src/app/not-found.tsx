"use client";

import Link from "next/link";

import { NotAvailableNotice } from "@/components/patterns/NotAvailableNotice";
import { buttonVariants } from "@/components/ui/button";

/** The app's 404: an unmatched URL, or a resource slug with no surface. */
export default function NotFound() {
  return (
    <NotAvailableNotice
      title="Page not found"
      message="There is nothing at this address."
      action={
        <Link href="/" className={buttonVariants({ variant: "outline", size: "sm" })}>
          Go to Overview
        </Link>
      }
    />
  );
}
