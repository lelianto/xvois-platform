"use client";

import { Load, Row, Rows, useSaid } from "@/components/account/parts";
import { ErrorLine } from "@/components/account/sign-in";
import { day } from "@/components/account/text";
import { useAction, useLoad } from "@/components/account/use-load";
import { Block } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

interface Device {
  id: string;
  current: boolean;
  device: string;
  createdAt: string;
  lastUsedAt: string;
}

const loadDevices = async () => (await api<{ sessions: Device[] }>("/api/account/sessions")).sessions;

export function Devices() {
  const { state, reload, retry } = useLoad(loadDevices);
  const { busy, error, act } = useAction();
  const { say, said } = useSaid();

  const end = (id: string, done: string) =>
    act(id, async () => {
      await api(`/api/account/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      await reload();
      say(done);
    });

  return (
    <Block id="devices" title="Devices" description="Where you are signed in. Sign out a device that you do not know or no longer use.">
      {said}
      <Load of={state} what="your devices" onRetry={retry}>
        {(devices) => (
          <>
            <Rows label="Devices">
              {[...devices]
                .sort((a, b) => Number(b.current) - Number(a.current))
                .map((device) => (
                  <Row
                    key={device.id}
                    title={device.device}
                    badge={device.current ? <Badge>This device</Badge> : null}
                    detail={`Signed in on ${day(device.createdAt)}. Last used on ${day(device.lastUsedAt)}.`}
                    action={
                      device.current ? null : (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={busy === device.id ? undefined : `Sign out ${device.device}`}
                          aria-disabled={busy !== null}
                          onClick={() => end(device.id, `${device.device} is signed out.`)}
                        >
                          {busy === device.id ? "Signing out..." : "Sign out"}
                        </Button>
                      )
                    }
                  />
                ))}
            </Rows>
            {devices.length > 1 ? (
              <Button
                variant="secondary"
                className="mt-4"
                aria-disabled={busy !== null}
                onClick={() => end("others", "All other devices are signed out.")}
              >
                {busy === "others" ? "Signing out..." : "Sign out all other devices"}
              </Button>
            ) : null}
          </>
        )}
      </Load>
      {error ? <ErrorLine text={error} /> : null}
    </Block>
  );
}
