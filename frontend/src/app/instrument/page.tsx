"use client";
import { PianoStudio } from "@/components/instrument/PianoStudio";
export default function Page() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <PianoStudio chordNotes={[60, 64, 67]} rootNote={60} chordLabel="C major"
        rightHandNotes={[64, 67, 72]} leftHandNotes={[48]} scaleNotes={[60,62,64,65,67,69,71]} />
    </main>
  );
}
