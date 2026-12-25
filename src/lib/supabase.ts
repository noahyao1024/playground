import { PostgrestClient } from "@supabase/postgrest-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Null when the environment does not describe a project.
 *
 *  These two used to fall back to the production URL and anon key written into
 *  this file. The key is public by design -- it ships in the browser bundle and
 *  RLS holds it to reads -- so it was not a leak, but the fallback was still the
 *  wrong shape: an environment that forgot to set these did not fail, it quietly
 *  attached to production. That is the last thing a preview or a second
 *  deployment should do, and it meant the project could not be pointed anywhere
 *  else without editing source.
 *
 *  Every caller already handles null by falling back to localStorage; until now
 *  those branches could not be reached, because the fallback guaranteed a
 *  client.
 *
 *  This is the part of supabase-js that reads tables, and only that: the
 *  browser does nothing else with it, and the rest -- sign-in, storage, live
 *  updates -- makes the whole 54 kB compressed to this part's 5. The key goes in
 *  `apikey` alone, which is all a reader who is not signed in needs, and the
 *  only header a new-style publishable key is taken in. */
export const supabase: PostgrestClient | null =
  url && anonKey ? new PostgrestClient(`${url}/rest/v1`, { headers: { apikey: anonKey } }) : null;
