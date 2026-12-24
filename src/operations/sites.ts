// What the operations on agents, functions and connections have in common about the sites that their
// containers reach (RUN-11) and about who is asked for approval.
import { all, getFunction, type Sites } from '../db.ts';
import { siteName } from '../sites.ts';
import { invalid, flag } from './registry.ts';

export const sitesInput = {
  sites: {
    type: ['array', 'null'],
    items: { type: 'string' },
    description: 'The sites the container reaches, over HTTP and HTTPS only: example.com is one site, *.example.com every name below it, * every site. null: there is no list, and it reaches everything, this machine and its network included',
  },
  sites_approval: flag('With a list of sites: whether approval is asked for when the container wants to reach another one. It waits for the decision, and what is approved stays open until the container is stopped. If false, other sites are refused. true when not given'),
};
export const approverInput = {
  approval_function_id: { type: ['integer', 'null'], description: 'The function that receives these requests, as the ones for tools described at connection_update, with the tool reach_sites and the names of the sites in the arguments; null: none' },
};

function checkSites(given: string[]): string[] {
  return [...new Set(given.map((text) => text.trim()).filter(Boolean).map((text) => {
    const [, below = '', name] = /^(?:https?:\/\/)?(\*\.)?(.*?)\/?$/i.exec(text)!;
    const site = siteName(name);
    if (!site && text !== '*') throw invalid(`'${text}' is not a site. Write one as example.com, every name below it as *.example.com, and every site as *. A part of a site or a port cannot be named.`);
    return site ? below + site : text;
  }))];
}

// What is to hold about the sites of a container: what is given, and the rest as it was. `own` is the
// function it is about, if it is one.
export function sitesOf(given: Partial<Sites>, own?: number): Sites {
  const { sites = null, sites_approval = true, approval_function_id = null } = given;
  if (approval_function_id !== null && !getFunction(approval_function_id)) throw invalid('There is no such function.');
  if (approval_function_id !== null && approval_function_id === own) throw invalid('A function cannot decide about itself.');
  return { sites: sites && checkSites(sites), sites_approval, approval_function_id };
}

// The names of the connections, agents and functions for which this function receives the requests.
export const approvesFor = (functionId: number) => ['connections', 'agents', 'functions']
  .flatMap((table) => all<{ name: string }>(`SELECT name FROM ${table} WHERE approval_function_id = ? ORDER BY name COLLATE NOCASE`, functionId).map(({ name }) => name));
