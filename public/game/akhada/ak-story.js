/* Akhada: the Arcade story. One frame story holds the ladder together (Barbarik's arrow calls
   every fighter to the akhada on the ghats), then each fighter has:
     why   why they answered the call (shown before their first fight)
     line  what they say when they stand in your way (shown before you fight them)
     end   their ending, when they win the whole ladder
   In the Mahabharata Barbarik, grandson of Bhima, promised his mother he would always fight for
   the side that was losing. His three arrows could end any war, so Krishna asked for his head, and
   that head watched the whole of Kurukshetra from a hilltop. The final fight turns on that vow. */
"use strict";

const STORY = {
  title: "Barbarik's Arrow",
  intro: [
    "On the night the Ganga runs gold, one arrow struck every akhada in India at once. Tied to it was a single line: Win eight fights on the ghats of Varanasi, then face me. Barbarik.",
    "Barbarik, grandson of Bhima, once watched all of Kurukshetra from a hilltop. His vow has never changed: he fights for whoever is losing. Whoever reaches him will be winning. That is why he will stand against them."
  ],
  finalLine: "You have won eight fights. You are winning. My vow says I must stand with the other side, and my first arrow never misses.",
  fighters: {
    rai: {
      why: "The akhada on Chandni Lane where Rai learnt to fight was sold off to builders. The prize is a deed to any ground in India. He means to win it back.",
      line: "Street rules. No bowing, no speeches. Show me your fists.",
      end: "Rai hangs the deed on the old lane wall. By spring the mud pit is dug again, and the street kids who used to watch from the rooftops are learning to fall properly."
    },
    kai: {
      why: "Every storm since the monsoon has followed Kai home. The old men say only someone who has beaten the whole akhada can tell the sky to stop.",
      line: "Blink and you miss the round. Try not to blink.",
      end: "The sky goes quiet the moment Barbarik bows. Kai walks home in the sun for the first time in a year, and for once he takes the long way."
    },
    rook: {
      why: "Raghav's kalari in Kerala keeps a list of masters who carried its name to the great akhadas. The last name on it is three hundred years old.",
      line: "I know a hundred and seven points in your body. I only need one.",
      end: "A new name is carved into the kalari wall, the first in three centuries. Raghav sweeps the floor that evening like any other student."
    },
    crane: {
      why: "Cheel runs kites over the rooftops of Old Delhi. She heard that Barbarik's arrow can cut any string in the sky. She wants to see if it can cut hers.",
      line: "Watch the sky, not my hands. Everyone does it wrong.",
      end: "Barbarik offers her an arrow as a trophy. Cheel asks for his bowstring instead, and that Sankranti her kite flies higher than anyone's."
    },
    ox: {
      why: "Bhola has swept the red earth of this very akhada for forty years. He did not answer the call. The call came to his doorstep, and he does not like strangers on his mitti.",
      line: "This is my akhada. You can leave on your feet or on my shoulders.",
      end: "Bhola rakes the pit smooth, oils it with mustard and buttermilk the old way, and puts a sign at the gate: Open to everyone. Wipe your feet."
    },
    rollback: {
      why: "Ranjit has lost this tournament ninety-nine times and rewound every one. He knows each fight by heart. This time he has promised himself not to touch the clock.",
      line: "I have seen how this ends. Shall we skip to that part?",
      end: "Ranjit wins without rewinding once. He checks his watch out of habit, laughs, and throws it into the Ganga."
    },
    surya: {
      why: "The Sun Stone of his desert fort was taken as the tournament's prize. Surya swore an oath at the fort gate to bring it home before the next solstice.",
      line: "The desert taught me patience. The sun taught me the rest.",
      end: "The Sun Stone returns to its niche above the fort gate. That night the sandstone glows like coals, and Surya finally sleeps."
    },
    hima: {
      why: "The glacier above Hima's village shrinks every year. Barbarik's head watched a whole war without blinking. She wants to ask what else he has seen.",
      line: "Winter does not hurry. It just arrives.",
      end: "Barbarik tells her about the rivers he watched from his hill. Hima walks home through the snow with a plan, and the village listens."
    },
    jogi: {
      why: "Jogi did not choose to come. His cobra slid out of its basket, pointed south towards Varanasi and would not move until he followed.",
      line: "She chose you. I am only the one holding the flute.",
      end: "The cobra curls up in the champion's garland and refuses to leave it. Jogi shrugs. They have both been travelling long enough."
    },
    meera: {
      why: "Meera's guru told her a dancer who has never fought cannot truly dance the Tandava. She has come to learn the steps the hard way.",
      line: "Keep the beat if you can. Most people lose it by the third bell.",
      end: "At the Lucknow festival Meera dances the Tandava at last. The audience swears the ghungroo bells rang like an akhada drum."
    },
    ashwatthama: {
      why: "Cursed to walk the earth for three thousand years, Ashwatthama has tried every way to end it. He is here for the one fighter who might outlast even him.",
      line: "I have outlived kings and gods. You are just a long afternoon.",
      end: "Ashwatthama lays down every astra he carries at Barbarik's feet. For the first time in an age, the wound on his brow stops aching."
    },
    jatayu: {
      why: "Jatayu fell defending Sita, but his wings were given one more flight. He guards the sky over the akhada, and nobody reaches Barbarik without passing him.",
      line: "I fought Ravana in the clouds. Come up and fight me in mine.",
      end: "Jatayu circles the ghats at dawn, then climbs towards the sun. This time nobody calls it a fall."
    },
    ghatotkacha: {
      why: "Barbarik is Ghatotkacha's son. Any fighter who wants to reach the son must first go through the father, and the father is the size of a hill.",
      line: "My son is waiting. I am the wall in front of him.",
      end: "Father and son sit on the temple steps, one huge and one quiet, and watch the boats until the diyas burn out."
    },
    barbarik: {
      why: "Barbarik has always fought for the losing side. Playing the ladder himself, he wants to know whether anyone can still beat the one who never misses.",
      line: "Pick a side. I will take the other one.",
      end: "Nobody was losing at the end, so for once Barbarik's vow let him rest. He unstrings his bow and sits on the hill to watch the next generation."
    }
  }
};
