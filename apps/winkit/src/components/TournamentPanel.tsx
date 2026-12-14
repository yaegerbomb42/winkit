"use client";
import { useEffect, useState } from "react";

type Bet = { id: string; title: string; impact: number; novelty: number; complexity: number };

export default function TournamentPanel() {
  const [bets, setBets] = useState<Bet[]>([]);
  useEffect(() => { fetch("/api/tournament").then((r) => r.json()).then((d) => setBets(d.bets || [])); }, []);
  return (
    <div style={{ padding: 24, fontFamily: "system-ui" }}>
      <h2>Tournament</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 12 }}>
        {["A", "B", "C"].map((c) => (
          <div key={c} style={{ border: "1px solid #ddd", borderRadius: 12, padding: 16 }}>
            <strong>Castle {c}</strong>
          </div>
        ))}
      </div>
      <ul>{bets.map((b) => <li key={b.id}>{b.title} (i{b.impact}/n{b.novelty}/c{b.complexity})</li>)}</ul>
    </div>
  );
}