import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config, hasSupabaseConfig } from "../config/env.js";

export function createSupabaseServiceClient(): SupabaseClient | null {
  if (!hasSupabaseConfig()) {
    return null;
  }

  return createClient(config.supabaseUrl!, config.supabaseServiceRoleKey!, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
