import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
function luminance(hex: string) { const values = [1,3,5].map(index => parseInt(hex.slice(index,index+2),16)/255).map(value => value<=0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4); return values.reduce((total,value,index)=>total+value*[0.2126,0.7152,0.0722][index],0); }
function contrast(a: string,b: string) { const values=[luminance(a),luminance(b)].sort((x,y)=>x-y); return (values[1]+0.05)/(values[0]+0.05); }
describe("actual small-screen text and control policy", () => {
  it("meets 4.5:1 on the actual inactive tab and white PDF metadata colors", () => {
    const tabs=readFileSync("app/(tabs)/_layout.tsx","utf8"); const docs=readFileSync("app/(tabs)/docs.tsx","utf8");
    const inactive=tabs.match(/tabBarInactiveTintColor:\s*"(#[\dA-Fa-f]{6})"/)![1];
    const background=tabs.match(/backgroundColor:\s*"(#[\dA-Fa-f]{6})"/)![1];
    const metadata=docs.match(/docMeta:\s*\{[^}]*color:\s*"(#[\dA-Fa-f]{6})"/)![1];
    expect(contrast(inactive,background)).toBeGreaterThanOrEqual(4.5); expect(contrast(metadata,"#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps the existing weather preference localized and explicit about fixed-source Bottighofen", () => {
    const settings=readFileSync("app/(tabs)/settings.tsx","utf8");
    for(const text of ["Bevorzugte Stadt", "Preferred city", "Bottighofen", "Speichern", "Save"]) expect(settings).toContain(text);
    expect(settings).toContain("accessibilityState={{ selected: language === lang }}");
    expect(settings).not.toContain('>LOCATIE WEER<'); expect(settings).not.toContain('placeholder="Bijv.');
  });
});
