import awsCdk from "../assets/technology/aws-cdk.svg?no-inline";
import discord from "../assets/technology/discord-icon.svg?no-inline";
import node from "../assets/technology/nodejs-icon.svg?no-inline";
import openAI from "../assets/technology/openai-icon.svg?no-inline";
import python from "../assets/technology/python.svg?no-inline";
import react from "../assets/technology/react.svg?no-inline";
import typeScript from "../assets/technology/typescript-icon.svg?no-inline";
import vitePlus from "../assets/technology/viteplus-icon.svg?no-inline";

const logos = new Map([
  ["Node.js", node],
  ["Python", python],
  ["React", react],
  ["TypeScript", typeScript],
  ["Vite+", vitePlus],
  ["OpenAI SDK", openAI],
  ["discord.py", discord],
  ["AWS CDK", awsCdk],
]);

export function TechnologyLogo({ name }: { readonly name: string }) {
  const src = logos.get(name);
  return src ? <img alt="" src={src} width={32} height={32} /> : null;
}
